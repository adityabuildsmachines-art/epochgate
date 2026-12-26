"""EpochGate — GPU FinOps Governance Engine (Python 3.14 Core Reference).

Implemented by The 6th Draft (Solo Founder: Aditya Kiran .V).
Zero third-party dependencies: uses Python 3.14 standard library + sqlite3.

Pipeline:
  1. Warning & Event Classification  -> classify_event()
  2. Human Checkpoint Decision Gate  -> apply_human_checkpoint()
  3. Disruptable vs. Avoidable Cost  -> compute_cost_split()
  4. Hybrid Billing Model            -> estimate_hybrid_fee()
"""

from __future__ import annotations

from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from enum import StrEnum
import sqlite3
from typing import Final


PYTHON_RUNTIME_TARGET: Final[str] = "Python 3.14"


class EventClassification(StrEnum):
    IDLE_ZOMBIE = "Idle Zombie"
    LOW_UTIL_STALL = "Low-Util Stall"
    RUNAWAY_SWEEP = "Runaway Sweep"
    CHECKPOINT_DRIFT = "Checkpoint Drift"
    NOMINAL = "Nominal"


class Severity(StrEnum):
    LOW = "Low"
    MEDIUM = "Medium"
    HIGH = "High"
    CRITICAL = "Critical"


class CheckpointDecision(StrEnum):
    PENDING = "Pending"
    APPROVED_TERMINATE = "Approved Terminate"
    KEEP_RUNNING = "Keep Running"


@dataclass(frozen=True, slots=True)
class TelemetrySignal:
    job_name: str
    gpu_model: str
    gpu_count: int
    hourly_rate: float
    utilization_pct: float
    idle_hours: float
    has_recent_checkpoint: bool = True
    is_production_critical: bool = False


@dataclass(frozen=True, slots=True)
class CostBreakdown:
    hourly_burn: float
    disruptable_cost: float
    avoidable_cost: float
    recoverable_pct: float


@dataclass(frozen=True, slots=True)
class GovernanceEvent:
    job_name: str
    gpu_model: str
    gpu_count: int
    classification: EventClassification
    severity: Severity
    warning_message: str
    checkpoint_status: CheckpointDecision
    disruptable_cost: float
    avoidable_cost: float
    created_at: str


def classify_event(signal: TelemetrySignal) -> tuple[EventClassification, Severity, str]:
    """Stage 1: Emit warning and classify the GPU telemetry event."""
    if signal.utilization_pct < 5.0 and signal.idle_hours >= 2.0:
        return (
            EventClassification.IDLE_ZOMBIE,
            Severity.HIGH if signal.gpu_count >= 8 else Severity.MEDIUM,
            (
                f"WARNING: {signal.job_name} ({signal.gpu_count}x {signal.gpu_model}) "
                f"has been idle for {signal.idle_hours:.1f}h at {signal.utilization_pct:.1f}% util."
            ),
        )

    if signal.utilization_pct < 25.0 and signal.idle_hours >= 1.0:
        return (
            EventClassification.LOW_UTIL_STALL,
            Severity.MEDIUM,
            (
                f"WARNING: Low GPU saturation ({signal.utilization_pct:.1f}%) detected on "
                f"{signal.job_name}. Likely dataloader bottleneck or stalled worker."
            ),
        )

    if not signal.has_recent_checkpoint and signal.idle_hours >= 0.5:
        return (
            EventClassification.CHECKPOINT_DRIFT,
            Severity.HIGH,
            (
                f"WARNING: {signal.job_name} has no recent checkpoint before potential preemption; "
                "manual review required."
            ),
        )

    if signal.gpu_count >= 16 and signal.idle_hours >= 4.0:
        return (
            EventClassification.RUNAWAY_SWEEP,
            Severity.CRITICAL,
            (
                f"WARNING: High-footprint sweep ({signal.gpu_count}x {signal.gpu_model}) "
                "exceeded expected runtime budget."
            ),
        )

    return (
        EventClassification.NOMINAL,
        Severity.LOW,
        f"{signal.job_name} is operating within nominal utilization thresholds.",
    )


def compute_cost_split(signal: TelemetrySignal, remaining_hours: float = 24.0) -> CostBreakdown:
    """Stage 3: Separate Disruptable Cost (at-risk work) from Avoidable Cost (waste)."""
    hourly_burn = max(0.0, signal.gpu_count * signal.hourly_rate)
    window_cost = hourly_burn * max(0.0, remaining_hours)

    if signal.utilization_pct < 10.0 and signal.has_recent_checkpoint and not signal.is_production_critical:
        avoidable_share = 0.85
    elif signal.is_production_critical or not signal.has_recent_checkpoint:
        avoidable_share = 0.20
    else:
        avoidable_share = max(0.15, min(0.75, (100.0 - signal.utilization_pct) / 100.0))

    avoidable = round(window_cost * avoidable_share, 2)
    disruptable = round(window_cost - avoidable, 2)
    recoverable_pct = round((avoidable / window_cost) * 100.0, 1) if window_cost else 0.0

    return CostBreakdown(
        hourly_burn=round(hourly_burn, 2),
        disruptable_cost=disruptable,
        avoidable_cost=avoidable,
        recoverable_pct=recoverable_pct,
    )


def evaluate_signal(signal: TelemetrySignal, remaining_hours: float = 24.0) -> GovernanceEvent:
    """Run Stage 1 + Stage 3 and queue at Stage 2 (Human Checkpoint)."""
    classification, severity, warning = classify_event(signal)
    costs = compute_cost_split(signal, remaining_hours=remaining_hours)

    return GovernanceEvent(
        job_name=signal.job_name,
        gpu_model=signal.gpu_model,
        gpu_count=signal.gpu_count,
        classification=classification,
        severity=severity,
        warning_message=warning,
        checkpoint_status=CheckpointDecision.PENDING,
        disruptable_cost=costs.disruptable_cost,
        avoidable_cost=costs.avoidable_cost,
        created_at=datetime.now(timezone.utc).isoformat(),
    )


def estimate_hybrid_fee(
    avoidable_cost_monthly: float,
    monthly_base_fee: float,
    savings_share_pct: float,
) -> dict[str, float]:
    """Hybrid commercial model: Monthly Base Fee + Savings Share %."""
    share_rate = max(0.0, min(100.0, savings_share_pct)) / 100.0
    savings_share_fee = round(max(0.0, avoidable_cost_monthly) * share_rate, 2)
    total_fee = round(max(0.0, monthly_base_fee) + savings_share_fee, 2)
    net_customer_savings = round(max(0.0, avoidable_cost_monthly) - total_fee, 2)

    return {
        "monthly_base_fee": round(max(0.0, monthly_base_fee), 2),
        "savings_share_fee": savings_share_fee,
        "total_epochgate_fee": total_fee,
        "net_customer_savings": net_customer_savings,
    }


class EpochGateSQLiteStore:
    """Lightweight SQLite persistence helper matching the web app schema."""

    def __init__(self, db_path: str = "epochgate.sqlite") -> None:
        self.db_path = db_path

    def record_event(self, event: GovernanceEvent) -> int:
        with sqlite3.connect(self.db_path) as conn:
            cursor = conn.execute(
                """
                INSERT INTO governance_events (
                    job_name, gpu_model, gpu_count, classification, severity,
                    warning_message, checkpoint_status, disruptable_cost, avoidable_cost
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    event.job_name,
                    event.gpu_model,
                    event.gpu_count,
                    str(event.classification),
                    str(event.severity),
                    event.warning_message,
                    str(event.checkpoint_status),
                    event.disruptable_cost,
                    event.avoidable_cost,
                ),
            )
            conn.commit()
            return int(cursor.lastrowid or 0)


if __name__ == "__main__":
    sample = TelemetrySignal(
        job_name="eval-sandbox-night",
        gpu_model="A100 80GB",
        gpu_count=8,
        hourly_rate=1.89,
        utilization_pct=2.4,
        idle_hours=6.7,
        has_recent_checkpoint=True,
    )
    event = evaluate_signal(sample, remaining_hours=24.0)
    print(f"Runtime target: {PYTHON_RUNTIME_TARGET}")
    print(asdict(event))
