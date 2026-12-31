/**
 * Autopilot's own icon (kb/plans/2026-12-30-autopilot-meter/index.md): a steering wheel, its crossbar bent into the V of
 * Vibench. Among the lucide icons of a menu it is an svg; on the Coordinator's pages a mask as their other icons are
 * (coordinator.css `.ic-autopilot`, the same paths).
 */
export function AutopilotIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3.1 10.4h3.4c.9 0 1.5.3 2.1 1l1.9 2.3a2 2 0 0 0 3 0l1.9-2.3c.6-.7 1.2-1 2.1-1h3.4M12 14.6V21" />
    </svg>
  );
}

/** Green while Autopilot is on. */
export function Wheel({ on }: { on: boolean }) {
  return <span className={`ic ic-autopilot${on ? ' lit' : ''}`} aria-hidden="true" />;
}
