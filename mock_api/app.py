"""FastAPI SIC-v1 Mock API serving Candidate H5 sessions, consent, stations, booking & DSR (#1807)."""

from __future__ import annotations

import re
import secrets
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

TASK_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = TASK_ROOT.parents[1] if len(TASK_ROOT.parents) >= 2 else TASK_ROOT
for _p in (str(TASK_ROOT), str(REPO_ROOT / "platform")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from rider_contract_v1 import (  # noqa: E402
    AgentAction,
    AgentMessageRequest,
    AgentMessageResponse,
    AgentProgress,
    AgentSessionCreateRequest,
    AgentSessionCreateResponse,
    create_candidate_token,
    create_ops_router,
)

SLOT_ORDER = ["name", "phone", "birth_ym", "city", "district", "has_ebike", "job_type"]
SLOT_PROMPTS: dict[str, tuple[str, list[str]]] = {
    "name": ("请问怎么称呼您？", ["王师傅", "李明"]),
    "phone": ("请留下 11 位联系手机号（系统加密存储）：", []),
    "birth_ym": ("您的出生年月是哪年哪月？（例如 1996-05）", ["1996-05", "1992-08", "2000-03"]),
    "city": ("您意向在哪个城市配送？", ["上海", "杭州", "深圳", "北京"]),
    "district": ("具体意向哪个区域？", ["浦东新区", "徐汇区", "西湖区", "南山区"]),
    "has_ebike": ("您目前是否自带合规电动车？", ["自带电动车", "需要租车"]),
    "job_type": ("您倾向全职专送还是兼职众包？", ["全职专送", "兼职众包"]),
}

MOCK_STATIONS: list[dict[str, Any]] = [
    {
        "station_id": "st_sh_pd_01",
        "name": "上海浦东陆家嘴站点",
        "city": "shanghai",
        "district": "浦东新区",
        "address": "浦东新区世纪大道 210 号",
        "open_quota": 12,
        "slots": ["明日 10:00", "明日 14:30", "后日 10:00"],
    },
    {
        "station_id": "st_sh_xh_01",
        "name": "上海徐汇漕河泾站点",
        "city": "shanghai",
        "district": "徐汇区",
        "address": "徐汇区宜山路 900 号",
        "open_quota": 8,
        "slots": ["明日 11:00", "明日 15:30"],
    },
    {
        "station_id": "st_hz_xh_01",
        "name": "杭州西湖文三路站点",
        "city": "hangzhou",
        "district": "西湖区",
        "address": "西湖区文三路 259 号",
        "open_quota": 10,
        "slots": ["明日 10:30", "明日 14:00"],
    },
]


class ConsentSubmitBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str = Field(..., min_length=4, max_length=64)
    policy_version: str = Field(..., min_length=1, max_length=32)
    accepted: bool
    accepted_at: str = Field(..., min_length=10, max_length=64)


class BookingCreateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str = Field(..., min_length=4, max_length=64)
    station_id: str = Field(..., min_length=4, max_length=64)
    slot_label: str = Field(..., min_length=2, max_length=64)


class DsrSubmitBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str = Field(..., min_length=4, max_length=64)
    right_type: str = Field(..., pattern="^(access|correct|delete|withdraw)$")
    note: str = Field(default="", max_length=300)


def _extract(text: str, current_slot: str | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    pm = re.search(r"(?<!\d)(1[3-9]\d{9})(?!\d)", re.sub(r"[\s\-]", "", text))
    if pm:
        out["phone"] = f"{pm.group(1)[:3]}****{pm.group(1)[-4:]}"
    bm = re.search(r"(19\d{2}|20[0-2]\d)[\-年/\.]?(0?[1-9]|1[0-2])", text)
    if bm:
        out["birth_ym"] = f"{bm.group(1)}-{int(bm.group(2)):02d}"
    for cn, code in (("上海", "shanghai"), ("杭州", "hangzhou"), ("深圳", "shenzhen"), ("北京", "beijing")):
        if cn in text:
            out["city"] = code
    for dist in ("浦东新区", "徐汇区", "西湖区", "南山区", "朝阳区", "浦东", "徐汇"):
        if dist in text:
            out["district"] = dist if dist.endswith("区") else f"{dist}区"
            break
    if any(k in text for k in ("自带", "有车", "有电动车")):
        out["has_ebike"] = True
    elif any(k in text for k in ("租车", "没车", "没有电动车")):
        out["has_ebike"] = False
    if any(k in text for k in ("全职", "专送")):
        out["job_type"] = "fulltime"
    elif any(k in text for k in ("兼职", "众包")):
        out["job_type"] = "parttime"
    nm = re.search(r"(?:我叫|我是|姓名[：:]?)([\u4e00-\u9fa5]{2,4})", text)
    if nm:
        out["name"] = nm.group(1)
    elif current_slot == "name" and re.fullmatch(r"[\u4e00-\u9fa5]{2,4}", text.strip()):
        out["name"] = text.strip()
    return out


def create_app() -> FastAPI:
    app = FastAPI(
        title="骑手招聘求职者端 H5 Mock API（SIC-v1）",
        version="1.0.0",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(create_ops_router("rider-candidate-h5-api"))

    sessions: dict[str, dict[str, Any]] = {}

    @app.post("/api/v1/agent/sessions", response_model=AgentSessionCreateResponse, tags=["h5"])
    def create_session(req: AgentSessionCreateRequest | None = None) -> AgentSessionCreateResponse:
        body = req or AgentSessionCreateRequest()
        sid = f"sess_{secrets.token_hex(8)}"
        sessions[sid] = {
            "session_id": sid,
            "source_channel": body.source_channel,
            "city": body.city or "shanghai",
            "consent": None,
            "slots": {},
            "booking": None,
            "dsr_records": [],
            "handoff": False,
        }
        return AgentSessionCreateResponse(session_id=sid, candidate_token=create_candidate_token(sid))

    @app.post("/api/v1/privacy/consent", tags=["h5"])
    def submit_consent(body: ConsentSubmitBody) -> dict[str, Any]:
        sess = sessions.get(body.session_id)
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "SESSION_NOT_FOUND", "message": "会话不存在"})
        if not body.accepted:
            raise HTTPException(
                status_code=400, detail={"code": "CONSENT_REQUIRED", "message": "未同意告知书无法开始报名"}
            )
        sess["consent"] = {
            "policy_version": body.policy_version,
            "accepted": True,
            "accepted_at": body.accepted_at,
        }
        return {"status": "recorded", **sess["consent"]}

    @app.post("/api/v1/agent/sessions/{session_id}/messages", response_model=AgentMessageResponse, tags=["h5"])
    def post_message(session_id: str, req: AgentMessageRequest) -> AgentMessageResponse:
        sess = sessions.get(session_id)
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "SESSION_NOT_FOUND", "message": "会话不存在"})
        if not sess["consent"]:
            raise HTTPException(
                status_code=403, detail={"code": "CONSENT_REQUIRED", "message": "请先签署个人信息告知同意书"}
            )

        txt = req.text.strip()
        if any(k in txt for k in ("转人工", "人工客服", "找专员")):
            sess["handoff"] = True
            filled = sum(1 for k in SLOT_ORDER if k in sess["slots"])
            return AgentMessageResponse(
                reply="已为您转接人工招聘专员，预计工作时间 10 分钟内回电，您也可继续完成自助报名。",
                quick_replies=["继续报名"],
                progress=AgentProgress(done=filled, total=7),
                actions=[AgentAction.HANDOFF],
            )

        if any(k in txt for k in ("健康证", "保险", "工资", "结算", "租车政策")):
            filled = sum(1 for k in SLOT_ORDER if k in sess["slots"])
            return AgentMessageResponse(
                reply=(
                    "上海地区新骑手可在入职后 7 日内补交健康证，满 30 个出勤日按站点标准补贴；"
                    "首单自动生效新职伤保障。出处：《上海站点入职与健康证政策手册》（v2026.12）"
                ),
                citations=[
                    {
                        "doc_id": "POL-SH-01",
                        "doc_name": "上海站点入职与健康证政策手册",
                        "version": "v2026.12",
                    }
                ],
                quick_replies=["继续填写报名信息"],
                progress=AgentProgress(done=filled, total=7),
                actions=[],
            )

        cur_missing = next((k for k in SLOT_ORDER if k not in sess["slots"]), None)
        extracted = _extract(txt, cur_missing)
        sess["slots"].update(extracted)

        if "birth_ym" in sess["slots"]:
            yr = int(str(sess["slots"]["birth_ym"]).split("-")[0])
            if 2026 - yr < 18:
                return AgentMessageResponse(
                    reply="依据法规要求，外卖配送岗位须年满 18 周岁方可报名。本次登记已礼貌终止，祝您生活顺利。",
                    quick_replies=[],
                    progress=AgentProgress(done=sum(1 for k in SLOT_ORDER if k in sess["slots"]), total=7),
                    actions=[AgentAction.END_MINOR],
                )

        nxt = next((k for k in SLOT_ORDER if k not in sess["slots"]), None)
        filled = sum(1 for k in SLOT_ORDER if k in sess["slots"])
        if nxt is None:
            return AgentMessageResponse(
                reply="7 项报名信息已全部收齐，已为您匹配附近可预约面试的站点，请直接选择合适时段。",
                quick_replies=["查看推荐站点"],
                progress=AgentProgress(done=7, total=7),
                actions=[AgentAction.SHOW_STATIONS],
            )

        prompt, chips = SLOT_PROMPTS[nxt]
        return AgentMessageResponse(
            reply=f"已记录信息（进度 {filled}/7）。{prompt}",
            quick_replies=chips,
            progress=AgentProgress(done=filled, total=7),
            actions=[],
        )

    @app.get("/api/v1/stations", tags=["h5"])
    def list_stations(city: str | None = None) -> dict[str, Any]:
        items = [s for s in MOCK_STATIONS if not city or s["city"] == city.lower()] or MOCK_STATIONS
        return {"stations": items}

    @app.post("/api/v1/bookings", tags=["h5"])
    def create_booking(body: BookingCreateBody) -> dict[str, Any]:
        sess = sessions.get(body.session_id)
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "SESSION_NOT_FOUND", "message": "会话不存在"})
        st = next((s for s in MOCK_STATIONS if s["station_id"] == body.station_id), None)
        if st is None:
            raise HTTPException(status_code=404, detail={"code": "STATION_NOT_FOUND", "message": "站点不存在"})
        booking = {
            "booking_id": f"bk_{secrets.token_hex(6)}",
            "station_id": st["station_id"],
            "station_name": st["name"],
            "address": st["address"],
            "slot_label": body.slot_label,
            "status": "booked",
            "created_at": datetime.now(UTC).isoformat(),
        }
        sess["booking"] = booking
        return booking

    @app.get("/api/v1/privacy/my-data/{session_id}", tags=["h5"])
    def get_my_data(session_id: str) -> dict[str, Any]:
        sess = sessions.get(session_id)
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "SESSION_NOT_FOUND", "message": "会话不存在或已清除"})
        return {
            "session_id": session_id,
            "source_channel": sess["source_channel"],
            "consent": sess["consent"],
            "slots": sess["slots"],
            "booking": sess["booking"],
            "dsr_records": sess["dsr_records"],
        }

    @app.post("/api/v1/privacy/dsr", tags=["h5"])
    def submit_dsr(body: DsrSubmitBody) -> dict[str, Any]:
        sess = sessions.get(body.session_id)
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "SESSION_NOT_FOUND", "message": "会话不存在"})
        rec = {
            "request_id": f"dsr_{secrets.token_hex(5)}",
            "right_type": body.right_type,
            "note": body.note,
            "status": "fulfilled",
            "processed_at": datetime.now(UTC).isoformat(),
        }
        if body.right_type in ("withdraw", "delete"):
            sessions.pop(body.session_id, None)
            return {**rec, "session_erased": True}
        sess["dsr_records"].append(rec)
        return {**rec, "session_erased": False}

    return app


app = create_app()
