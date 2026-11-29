"""Pydantic schema for the existing Driver Behavior And Safety telemetry."""
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr

Number = StrictFloat | StrictInt


class Location(BaseModel):
    model_config = ConfigDict(extra='allow', allow_inf_nan=False)
    latitude: Number = Field(ge=-90, le=90)
    longitude: Number = Field(ge=-180, le=180)


class DriverMonitoring(BaseModel):
    model_config = ConfigDict(extra='allow', allow_inf_nan=False)
    eyes_closed: StrictBool
    blink_duration_ms: Number = Field(ge=0)
    head_pose_yaw_deg: Number = Field(ge=-180, le=180)
    head_pose_pitch_deg: Number = Field(ge=-180, le=180)
    phone_detected: StrictBool
    face_visibility_pct: Number = Field(ge=0, le=100)


class Telemetry(BaseModel):
    model_config = ConfigDict(extra='allow', allow_inf_nan=False)
    schema_version: Literal['1.0']
    event_type: Literal['driver_telemetry']
    asset_id: StrictStr = Field(min_length=1)
    asset_type: StrictStr = Field(min_length=1)
    device_id: StrictStr = Field(min_length=1)
    driver_id: StrictStr = Field(min_length=1)
    trip_id: StrictStr = Field(min_length=1)
    timestamp: StrictStr
    speed_kmh: Number = Field(ge=0)
    accelerator_position_pct: Number = Field(ge=0, le=100)
    brake_pedal_position_pct: Number = Field(ge=0, le=100)
    brake_pressure_bar: Number = Field(ge=0)
    steering_angle_deg: Number
    steering_rate_deg_per_sec: Number
    longitudinal_acceleration_mps2: Number
    lateral_acceleration_mps2: Number
    vertical_acceleration_mps2: Number
    yaw_rate_deg_per_sec: Number
    abs_active: StrictBool
    traction_control_active: StrictBool
    seatbelt_fastened: StrictBool
    # Missing monitoring is allowed but is never treated as an attentive driver.
    driver_monitoring: Optional[DriverMonitoring] = None
    location: Location
