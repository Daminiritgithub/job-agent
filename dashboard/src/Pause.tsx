import { request, useAction } from "./api";

export function Pause({ paused, onChange }: { paused: boolean; onChange: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  return (
    <div className="pause">
      <p>{paused ? "The agent is paused. It won't search, score or make resumes." : "The agent is on. Pausing stops all work at once, even a run in progress."}</p>
      <button className={paused ? "button" : "quiet stop"} disabled={busy} onClick={() => void run(async () => {
        await request("PUT", "/settings/pause", { paused: !paused });
        await onChange();
      })}>{paused ? "Resume agent" : "Pause agent"}</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
