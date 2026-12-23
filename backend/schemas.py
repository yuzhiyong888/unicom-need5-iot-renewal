from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Rules(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    billing_day: int = Field(26, ge=1, le=31)
    run_day: int = Field(25, ge=1, le=31)
    postpaid_threshold_pct: float = Field(95, gt=0, le=100)
    single_card_anomaly_mult: float = Field(3, gt=0)
    single_card_anomaly_share_pct: float = Field(15, ge=0, le=100)
    overage_price_per_gb: float = Field(30, ge=0)
    prepaid_skip_auto_renew: bool = True
    prepaid_first_days: int = Field(15, ge=1, le=365)
    prepaid_second_days: int = Field(3, ge=0)
    grace_default_days: int = Field(360, ge=1, le=36500)
    grace_advance_months: int = Field(1, ge=1, le=24)
    recovery_rate_pct: float = Field(45, ge=0, le=100)

    @model_validator(mode="after")
    def check_windows(self):
        self.prepaid_skip_auto_renew = True
        if self.prepaid_second_days >= self.prepaid_first_days:
            raise ValueError("二次提醒天数必须小于首次提醒天数")
        return self


class Simulation(BaseModel):
    card_count: int = Field(100000, ge=10000, le=500000)
    ref_date: date = date(2026, 7, 25)
    seed: int = Field(42, ge=0, le=2**32 - 1)


class Update(BaseModel):
    status: Literal["pending", "notified", "contacted", "resolved"]
    note: str = ""
    operator: str = "主管"


class Send(BaseModel):
    alert_ids: list[str] = Field(min_length=1)
    channel: Literal["sms", "voice", "wecom"]
    recipient_role: Literal["manager", "customer", "both"]
    custom_content: str = ""


class Refresh(BaseModel):
    force_refresh: bool = False


class Question(BaseModel):
    conversation: str = Field("", max_length=48, pattern=r"^[a-zA-Z0-9_-]*$")
    online: bool = True
    task: str = Field("", max_length=32)
    alert_id: str = Field("", max_length=80)
    previous: str = Field("", max_length=24)
    candidates: list[str] = Field(default_factory=list, max_length=10)
    manager: str = ""
    question: str = Field(min_length=1, max_length=500)


class Demo(BaseModel):
    scenario: Literal["normal_25th", "captcha_blocked"]


class WebhookConfig(BaseModel):
    enabled: bool = False
    url: str = ""
    provider: Literal["auto", "wecom", "feishu", "dingtalk"] = "auto"
    h5_base_url: str = "http://127.0.0.1:8000"
