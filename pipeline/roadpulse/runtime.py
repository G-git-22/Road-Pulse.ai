"""Kafka runtime shared by all four RoadPulse custom transforms.

Delivery semantics (at-least-once, idempotent downstream):
  1. consume a batch, run the stage logic, produce outputs + DLQ records
  2. flush and wait for broker acknowledgement (acks=all, idempotent producer)
  3. every SNAPSHOT_SECONDS write a compressed state snapshot (containing the
     offsets it reflects) to the state topic, wait for the ack, THEN commit offsets.
After a restart the stage restores the latest snapshot and resumes from the
committed offsets, which match the snapshot, so window state is never ahead of or
behind the input position. Replayed outputs carry the same deterministic ids, and
every downstream stage drops ids it has already seen.
"""
import base64
import importlib
import json
import os
import signal
import sys
import time
import zlib
from collections import Counter

from confluent_kafka import Consumer, KafkaError, KafkaException, Producer, TopicPartition

from .common import BadEvent, cfg, encode, iso, stable_id

STAGE = os.getenv('RP_STAGE', '').strip()
PREFIX = os.getenv('RP_TOPIC_PREFIX', 'crash-tester_roadpulse-')
GROUP_PREFIX = os.getenv('RP_GROUP_PREFIX', 'crash-tester_roadpulse-')
INPUT_TOPIC = os.getenv('RP_INPUT_TOPIC', 'crash-tester_driver-behavior-safety')
INPUTS = {'quality': [INPUT_TOPIC], 'intelligence': [PREFIX + 'validated'],
          'collective': [PREFIX + 'enriched'], 'advisory': [PREFIX + 'risk-episodes', PREFIX + 'validated']}
STATE_TOPIC = PREFIX + 'state'
DLQ = 'dlq'
BATCH = cfg('BATCH_SIZE', 100)
POLL_S = cfg('POLL_TIMEOUT_SECONDS', 0.2)
TICK_S = cfg('TICK_SECONDS', 5.0)
SNAPSHOT_S = cfg('SNAPSHOT_SECONDS', 5.0)
REPORT_S = cfg('METRICS_SECONDS', 30.0)
KAFKA_RETRIES = cfg('KAFKA_MAX_RETRIES', 5)
PROCESS_RETRIES = cfg('PROCESS_MAX_RETRIES', 2)
MAX_STATE_BYTES = cfg('MAX_STATE_BYTES', 900000)


def log(**fields):
    print(json.dumps({'ts': iso(time.time()), 'stage': STAGE, **fields}, default=str), flush=True)


def kafka_settings():
    password = os.getenv('KAFKA_PASSWORD')
    if not password:
        log(level='fatal', error='KAFKA_PASSWORD is not set')
        sys.exit(2)
    return {'bootstrap.servers': os.getenv('KAFKA_BOOTSTRAP_SERVERS', '20.219.168.118:9093'),
            'security.protocol': os.getenv('KAFKA_SECURITY_PROTOCOL', 'SASL_PLAINTEXT'),
            'sasl.mechanism': os.getenv('KAFKA_SASL_MECHANISM', 'SCRAM-SHA-512'),
            'sasl.username': os.getenv('KAFKA_USERNAME', 'crash-tester'),
            'sasl.password': password, 'socket.timeout.ms': 15000}


def backoff(attempt):
    return min(5.0, 0.2 * 2 ** attempt)  # bounded exponential backoff


def with_retries(what, action):
    for attempt in range(KAFKA_RETRIES + 1):
        try:
            return action()
        except KafkaException as exc:
            err = exc.args[0] if exc.args else None
            retriable = isinstance(err, KafkaError) and (err.retriable() or err.code() in (
                KafkaError._TIMED_OUT, KafkaError._TRANSPORT, KafkaError._ALL_BROKERS_DOWN))
            if attempt == KAFKA_RETRIES or not retriable:
                raise
            log(level='warn', action=what, attempt=attempt + 1, error=str(exc))
            time.sleep(backoff(attempt))
        except RuntimeError as exc:
            if attempt == KAFKA_RETRIES:
                raise
            log(level='warn', action=what, attempt=attempt + 1, error=str(exc))
            time.sleep(backoff(attempt))


def encode_snapshot(state, saved_at_ns=None):
    """Compress and validate a stage state snapshot against MAX_STATE_BYTES."""
    blob = zlib.compress(encode({'saved_at': saved_at_ns if saved_at_ns is not None else time.time_ns(), 'state': state}), 3)
    if len(blob) > MAX_STATE_BYTES:
        raise RuntimeError(f'state snapshot {len(blob)} bytes exceeds budget {MAX_STATE_BYTES}')
    return blob


def decode_snapshot(blob):
    """Decompress and parse a stage state snapshot produced by encode_snapshot."""
    return json.loads(zlib.decompress(blob))


def restore(settings):
    """Read the newest snapshot for this stage from the state topic (bounded by its retention)."""
    consumer = Consumer({**settings, 'group.id': GROUP_PREFIX + STAGE + '-restore',
                         'enable.auto.commit': False, 'enable.partition.eof': True})
    best = None
    try:
        meta = consumer.list_topics(STATE_TOPIC, timeout=15).topics.get(STATE_TOPIC)
        if meta is None or meta.error:
            raise KafkaException(meta.error if meta else KafkaError(KafkaError.UNKNOWN_TOPIC_OR_PART))
        ends, assign = {}, []
        for p in meta.partitions:
            low, high = consumer.get_watermark_offsets(TopicPartition(STATE_TOPIC, p), timeout=15)
            if high > low:
                ends[p] = high
                assign.append(TopicPartition(STATE_TOPIC, p, low))
        if assign:
            consumer.assign(assign)
        deadline = time.monotonic() + cfg('RESTORE_TIMEOUT_SECONDS', 60.0)
        while ends:
            if time.monotonic() > deadline:
                raise RuntimeError('state restore timed out')
            msg = consumer.poll(0.5)
            if msg is None:
                continue
            if msg.error():
                if msg.error().code() == KafkaError._PARTITION_EOF:
                    ends.pop(msg.partition(), None)
                    continue
                raise KafkaException(msg.error())
            if msg.key() == STAGE.encode():
                snap = decode_snapshot(msg.value())
                if best is None or snap['saved_at'] > best['saved_at']:
                    best = snap
            if msg.offset() >= ends.get(msg.partition(), 0) - 1:
                ends.pop(msg.partition(), None)
    finally:
        consumer.close()
    return best


def dead_letter(msg, exc, retries, now):
    payload = msg.value() or b''
    source = {'topic': msg.topic(), 'partition': msg.partition(), 'offset': msg.offset()}
    try:
        original = json.loads(payload)
    except (ValueError, UnicodeDecodeError):
        original = None
    rec = {'schema_version': '1.0', 'event_type': 'dead_letter',
           'id': stable_id(STAGE, source['topic'], source['partition'], source['offset']),
           'processing_stage': STAGE, 'error_type': type(exc).__name__, 'error_description': str(exc)[:1000],
           'failure_timestamp': iso(now), 'retry_count': retries, 'source': source,
           'original_payload': original,
           'original_payload_base64': None if original is not None else base64.b64encode(payload).decode()}
    key = (msg.key() or b'').decode('utf-8', 'replace') or rec['id']
    return (DLQ, key, rec)


def run():
    if STAGE not in INPUTS:
        log(level='fatal', error=f'RP_STAGE must be one of {sorted(INPUTS)}, got {STAGE!r}')
        sys.exit(2)
    stage = importlib.import_module(f'roadpulse.{STAGE}')
    settings = kafka_settings()
    snap = with_retries('restore', lambda: restore(settings))
    state = snap['state'] if snap else {}
    log(level='info', event='started', inputs=INPUTS[STAGE], restored=bool(snap),
        restored_saved_at=iso(snap['saved_at'] / 1e9) if snap else None)

    metrics, lag = Counter(), {}
    latencies, e2e = [], []

    def stats_cb(raw):
        for topic, data in json.loads(raw).get('topics', {}).items():
            for part, info in data.get('partitions', {}).items():
                if part != '-1' and info.get('consumer_lag', -1) >= 0:
                    lag[f'{topic}:{part}'] = info['consumer_lag']

    consumer = Consumer({**settings, 'group.id': GROUP_PREFIX + STAGE, 'enable.auto.commit': False,
                         'auto.offset.reset': 'latest' if STAGE == 'quality' else 'earliest',
                         'statistics.interval.ms': 15000, 'stats_cb': stats_cb})
    producer = Producer({**settings, 'acks': 'all', 'enable.idempotence': True, 'linger.ms': 5,
                         'message.timeout.ms': 30000, 'retry.backoff.ms': 200, 'retry.backoff.max.ms': 2000})
    running = True

    def stop(*_):
        nonlocal running
        running = False
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    consumer.subscribe(INPUTS[STAGE])

    pending_offsets = {}
    next_tick = next_snap = 0.0
    next_report = time.monotonic() + REPORT_S

    def publish(outputs):
        if not outputs:
            return
        errors = []

        def on_delivery(err, _msg):
            if err:
                errors.append(err)
        for topic, key, record in outputs:
            value = encode(record)
            while True:
                try:
                    producer.produce(PREFIX + topic, key=str(key).encode(), value=value, on_delivery=on_delivery)
                    break
                except BufferError:
                    producer.poll(0.1)
        if producer.flush(30) > 0:
            raise RuntimeError('output acknowledgement timed out; offsets not committed')
        if errors:
            raise KafkaException(errors[0])

    def checkpoint():
        if not pending_offsets:
            return
        blob = encode_snapshot(state)
        errors = []
        producer.produce(STATE_TOPIC, key=STAGE.encode(), value=blob,
                         on_delivery=lambda err, _m: errors.append(err) if err else None)
        if producer.flush(30) > 0 or errors:
            raise RuntimeError('state snapshot not acknowledged; offsets not committed')
        result = consumer.commit(offsets=list(pending_offsets.values()), asynchronous=False)
        bad = [p.error for p in result if p.error]
        if bad:
            raise KafkaException(bad[0])
        metrics['commits'] += 1
        metrics['state_bytes'] = len(blob)
        pending_offsets.clear()

    try:
        while running:
            msgs = consumer.consume(BATCH, timeout=POLL_S)
            now = time.time()
            outputs = []
            if now >= next_tick:
                outputs.extend(stage.tick(state, now))
                next_tick = now + TICK_S
            for msg in msgs:
                if msg.error():
                    if msg.error().code() == KafkaError._PARTITION_EOF:
                        continue
                    raise KafkaException(msg.error())
                metrics['consumed'] += 1
                started = time.perf_counter()
                attempt, result, event = 0, None, None
                while True:
                    try:
                        event = json.loads(msg.value() or b'')
                        result = stage.process(event, state, now,
                                               {'topic': msg.topic(), 'partition': msg.partition(),
                                                'offset': msg.offset()})
                        break
                    except (BadEvent, ValueError, UnicodeDecodeError, KeyError, TypeError) as exc:
                        result = [dead_letter(msg, exc, attempt, now)]  # permanent: data problem
                        metrics['invalid'] += 1
                        break
                    except Exception as exc:  # unexpected: retry a bounded number of times
                        if attempt >= PROCESS_RETRIES:
                            result = [dead_letter(msg, exc, attempt, now)]
                            metrics['processing_errors'] += 1
                            break
                        attempt += 1
                        time.sleep(backoff(attempt))
                if not result and STAGE == 'quality':
                    metrics['duplicates'] += 1
                for topic, _k, _r in result:
                    metrics[f'out_{topic}'] += 1
                outputs.extend(result)
                latencies.append((time.perf_counter() - started) * 1000)
                rp = event.get('roadpulse') if isinstance(event, dict) else None
                if not rp and result and isinstance(result[0][2].get('roadpulse'), dict):
                    rp = result[0][2]['roadpulse']
                if rp and rp.get('event_time'):
                    e2e.append((now - rp['event_time']) * 1000)
                pending_offsets[(msg.topic(), msg.partition())] = TopicPartition(
                    msg.topic(), msg.partition(), msg.offset() + 1)
            with_retries('publish', lambda: publish(outputs))
            if pending_offsets and now >= next_snap:
                with_retries('checkpoint', checkpoint)
                next_snap = now + SNAPSHOT_S
            if time.monotonic() >= next_report:
                lat_sorted, e2e_sorted = sorted(latencies), sorted(e2e)

                def pct(data, p):
                    return round(data[min(len(data) - 1, int(p * len(data)))], 3) if data else None
                log(level='metrics', interval_s=REPORT_S, **metrics,
                    throughput_eps=round(metrics['consumed'] / REPORT_S, 2),
                    processing_ms_p50=pct(lat_sorted, 0.5), processing_ms_p95=pct(lat_sorted, 0.95),
                    processing_ms_max=pct(lat_sorted, 1.0),
                    event_to_stage_ms_p50=pct(e2e_sorted, 0.5), event_to_stage_ms_p95=pct(e2e_sorted, 0.95),
                    consumer_lag=dict(lag))
                metrics.clear()
                latencies.clear()
                e2e.clear()
                next_report = time.monotonic() + REPORT_S
    finally:
        try:
            if pending_offsets:
                checkpoint()
        except Exception as exc:  # noqa: BLE001 - shutting down, offsets stay uncommitted
            log(level='warn', event='final_checkpoint_failed', error=str(exc))
        consumer.close()
        log(level='info', event='stopped')
