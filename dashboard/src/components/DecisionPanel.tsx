import type { Claim } from "../api";
import { money, time } from "../format";
import { DecisionChip } from "./Chips";
import { SignOffForm } from "./SignOffForm";

export function DecisionPanel({
  claim,
  onSignedOff,
}: Readonly<{ claim: Claim; onSignedOff: () => void }>) {
  const { decision, payment } = claim;

  return (
    <section className="panel" aria-labelledby="decision-title">
      <h2 id="decision-title">Decision</h2>
      {!decision && (
        <p className="muted">
          {claim.status === "in_progress"
            ? "The agent is working on this claim."
            : "The agent hasn't started on this claim."}
        </p>
      )}
      {decision && (
        <>
          <div className="decision-line">
            <DecisionChip
              decision={decision.decision}
              reason={decision.reason}
            />
            {decision.decision === "approve" && (
              <span className="payout mono">{money(decision.payout)}</span>
            )}
          </div>
          <details className="decision-card" open>
            <summary>
              <span className="decision-card-label">Agent explanation</span>
              <span className="decision-card-summary">
                {decision.reason.replace(/\s+/g, " ").trim()}
              </span>
            </summary>
            <div className="decision-card-details">
              <p className="section-ref">{decision.section}</p>
              <p className="reason">{decision.reason}</p>
              <p className="small muted">
                Decided at {time(decision.decided_at)}
              </p>
            </div>
          </details>
        </>
      )}
      {payment && (
        <p className="payment">
          Paid <span className="mono">{money(payment.amount)}</span>
          {payment.signed_off_by && `, signed off by ${payment.signed_off_by}`}
        </p>
      )}
      {decision?.decision === "approve" &&
        !payment &&
        claim.status === "decided" && <p className="payment">Not paid yet</p>}
      {decision && claim.status === "waiting_for_sign_off" && (
        <div className="sign-off">
          <p>
            The payment of{" "}
            <span className="mono">{money(decision.payout)}</span> is over the
            approval limit and waits for a handler's sign-off.
          </p>
          <SignOffForm claimId={claim.claim_id} onSignedOff={onSignedOff} />
        </div>
      )}
    </section>
  );
}
