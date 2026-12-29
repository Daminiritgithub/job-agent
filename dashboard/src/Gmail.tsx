import { useEffect, useState } from "react";
import { request, showMoment, useAction, useData } from "./api";

interface GmailData {
  address: string;
  connected: boolean;
  connectedAt?: string;
  lastReadAt?: string | null;
  error?: string | null;
  unreadable: number;
  unreadableFrom: string | null;
}

const RESULTS: Record<string, string> = {
  connected: "Gmail is connected.",
  wrong_account: "That was a different Google account. Choose the account you use to sign in here.",
  permissions: "Both permissions are needed. Connect again and tick both boxes.",
  failed: "Gmail wasn't connected. Please try again.",
};

export function Gmail() {
  const { data, error, reload } = useData<GmailData>("/gmail");
  const { busy, error: problem, run } = useAction();
  const [message, setMessage] = useState(RESULTS[new URLSearchParams(location.search).get("gmail") ?? ""] ?? "");
  const failed = message !== "" && message !== RESULTS.connected && (!data?.connected || Object.values(RESULTS).includes(message));
  // The result is shown once, not again after a refresh.
  useEffect(() => { if (location.search) history.replaceState(null, "", `/${location.hash}`); }, []);
  if (!data) return error ? <p className="error" role="alert">{error}</p> : <p>Loading Gmail…</p>;

  return (
    <section>
      <h2>Gmail</h2>
      {message && <p className={failed ? "error" : undefined} role={failed ? "alert" : "status"}>{message}</p>}
      {data.error && <p className="error" role="alert">{data.error}</p>}
      {data.connected ? (
        <>
          <p>Connected to {data.address}. {data.lastReadAt ? `Last checked ${showMoment(data.lastReadAt)}.` : "Not checked yet."}</p>
          {data.unreadable > 0 && <p>{data.unreadable === 1 ? "1 job alert" : `${data.unreadable} job alerts`} couldn't be read, from {data.unreadableFrom}. Open them in Gmail.</p>}
          <div className="actions">
            <button className="quiet" disabled={busy} onClick={() => void run(async () => {
              setMessage("");
              await request("POST", "/gmail/report");
              setMessage(`Report sent to ${data.address}.`);
            })}>Email me a report now</button>
            {data.error && <a className="quiet" href="/api/auth/gmail">Connect again</a>}
            <button className="quiet stop" disabled={busy} onClick={() => {
              if (!confirm("Disconnect Gmail? Job alerts, recruiter emails and the daily report will stop.")) return;
              void run(async () => {
                const { revoked } = await request<{ revoked: boolean }>("POST", "/gmail/disconnect");
                setMessage(revoked ? "Gmail is disconnected." : "Gmail is disconnected here, but Google didn't confirm. Also remove Job Agent at myaccount.google.com/connections.");
                await reload();
              });
            }}>Disconnect</button>
          </div>
        </>
      ) : (
        <>
          <p>Connect {data.address} to read job alerts and employer replies, and to email you a daily report. Emails are sent only to you, never to recruiters.</p>
          <div className="actions"><a className="button" href="/api/auth/gmail">Connect Gmail</a></div>
        </>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}
    </section>
  );
}
