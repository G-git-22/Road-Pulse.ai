"""Scenario tests A-H: synthetic, labelled readings run through all four real stages in memory."""
import pytest

import scenarios as sc

ALL = {s.key: s for s in sc.scenarios()}


QUICK = {s.key: s for s in sc.scenarios(quick=True)}


@pytest.mark.parametrize('key', sorted(ALL))
def test_scenario(key):
    res = sc.run(ALL[key])
    ok, actual = sc.check(res)
    assert ok, f'{key} {ALL[key].title}: {actual}'


@pytest.mark.parametrize('key', sorted(QUICK))
def test_quick_demo_scenario(key):
    res = sc.run(QUICK[key])
    ok, actual = sc.check(res)
    assert ok, f'quick {key} {QUICK[key].title}: {actual}'


def test_scenario_readings_are_labelled_synthetic():
    res = sc.run(ALL['C'])
    for rec in res['out']['validated']:
        assert rec['data_mode'] == 'SIMULATION'
        assert rec['event_source'] == sc.SOURCE
        assert rec['asset_id'].startswith('SIM_')


def test_individual_event_never_escalates_even_with_more_traffic():
    s = ALL['B']
    res = sc.run(s)
    assert all(e['status'] != 'ELEVATED' for e in res['out']['risk-episodes'])
    assert all(e['unique_affected_vehicles'] <= 1 for e in res['out']['risk-episodes'])


def test_episode_record_is_traceable_to_source_readings():
    res = sc.run(ALL['C'])
    validated_ids = {v['roadpulse']['event_id'] for v in res['out']['validated']}
    elevated = [e for e in res['out']['risk-episodes'] if e['status'] == 'ELEVATED']
    assert elevated
    for ev in elevated[-1]['evidence']:
        assert ev['event_id'] in validated_ids  # every evidence row links back to a validated reading
        assert ev['triggered_rules'] and ev['triggered_rules'][0]['values'] and ev['triggered_rules'][0]['thresholds']


def test_advisory_not_sent_to_trucks_already_in_the_evidence():
    res = sc.run(ALL['H'])
    assert res['out']['advisories']
    for adv in res['out']['advisories']:
        # a truck that already reported the hazard is not warned about it; a truck warned
        # earlier may still brake there later and become evidence itself (TRUCK_04 in H)
        assert adv['asset_id'] not in adv['hazard']['contributing_assets']
        assert adv['distance_m'] <= 1500 and adv['closing_m'] > 0


def test_post_attaches_bearer_token_when_provided(monkeypatch):
    seen = []

    class _Resp:
        def read(self):
            return b'{"accepted":1}'

    def fake_urlopen(req, timeout=5):
        seen.append(dict(req.header_items()))
        return _Resp()

    monkeypatch.setattr(sc.urllib.request, 'urlopen', fake_urlopen)
    res = sc.run(QUICK['B'])
    sent = sc.post(res, 'https://example.com/api/sim/ingest', speed=10_000.0, token='secret-123')
    assert sent > 0
    assert all(h.get('Authorization') == 'Bearer secret-123' for h in seen)
    assert sc._auth_headers('Bearer already-prefixed')['Authorization'] == 'Bearer already-prefixed'
    assert 'Authorization' not in sc._auth_headers('')


def test_counterfactual_leave_one_out_reflects_elevated_threshold():
    res = sc.run(QUICK['I'])
    elevated = [e for e in res['out']['risk-episodes'] if e['status'] == 'ELEVATED']
    assert elevated
    cf = elevated[-1]['counterfactual']
    assert cf['currently_elevated'] is True
    assert cf['decisive_vehicle'] is not None
    assert cf['would_remain_elevated_without_top'] is False


def test_counterfactual_safety_comparison_reports_corroboration_and_lead_time():
    res = sc.run(QUICK['H'])
    comp = sc.counterfactual_safety_comparison(res)
    assert comp['mode'] == 'MODELED_SIMULATION'
    assert comp['corroboration_delay_s'] is not None and comp['corroboration_delay_s'] > 0
    assert comp['advisories_generated'] >= 1
    assert comp['max_warning_lead_time_s'] is not None and comp['max_warning_lead_time_s'] >= 0
