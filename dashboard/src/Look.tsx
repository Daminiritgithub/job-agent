/** The app belongs to one person, so her name is part of it. Damini means lightning, which is why the mark is a bolt. */
export const OWNER = "Damini";

const ICONS = {
  overview: "M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z",
  matches: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.500 9.700l5.900-.8z",
  jobs: "M4 8.500h16V19H4zM9 8.500V5h6v3.500M4 13h16",
  resumes: "M6 3.500h8l4 4V20.500H6zM14 3.500v4h4M9 12h6M9 16h6",
  applications: "M20 4 3.500 10.500l6.500 3 3 6.500zM20 4 10 13.500",
  approvals: "M12 3.500 19 6v6c0 4-3 7-7 8.500C8 19 5 16 5 12V6zM9 12l2.200 2.200L15.200 10",
  responses: "M3.500 6h17v12h-17zM3.500 7l8.500 6 8.500-6",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500c.8-4 3.700-6 7.500-6s6.700 2 7.500 6",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 9.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400zM9 19.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400z",
  more: "M4 7h16M4 12h16M4 17h16",
};
export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>;
}

export function Bolt({ className = "bolt" }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true"><path d="M13.800 1.500 4 13.700h6.200L8.600 22.500 20 9.400h-6.900z" /></svg>;
}

export function Brand() {
  return <span className="brand"><span className="mark"><Bolt /></span><span><strong>{OWNER}</strong><small>Job Agent</small></span></span>;
}

/** The score as a ring that fills up. */
export function Score({ value }: { value: number }) {
  const level = value >= 80 ? "high" : value >= 70 ? "mid" : "low";
  return (
    <span className={`ring ${level}`} role="img" aria-label={`Score ${value} out of 100`}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="20" />
        <circle className="fill" cx="24" cy="24" r="20" pathLength={100} strokeDasharray={`${value} 100`} />
      </svg>
      <b aria-hidden="true">{value}</b>
    </span>
  );
}

/** A coloured tile with the company's first letter. The same company always gets the same colour. */
export function Company({ name }: { name: string }) {
  const tone = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 5;
  return <span className={`company tone${tone}`} aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>;
}

/** Tells the page frame to celebrate an application. */
export const celebrate = (job: string) => dispatchEvent(new CustomEvent("applied", { detail: job }));
