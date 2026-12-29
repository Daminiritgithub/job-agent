/** Reads the questions on a company's application form, sorts them, and suggests answers from confirmed facts. */

export interface Question {
  kind: "salary" | "legal" | "demographic" | "relocation" | "unknown_question";
  text: string;
  required: boolean;
  choices: string[] | null;
  multiple: boolean;
}

export interface Facts {
  ctcMinLpa: number | null;
  ctcMaxLpa: number | null;
  noticeDays: number | null;
  employer: string | null;
}

/** Every kind needs the owner's answer. The kind only decides the label and whether an answer may be suggested. */
const KINDS: [Question["kind"], RegExp][] = [
  ["demographic", /\b(gender|sex|pronouns?|race|racial|ethnic\w*|hispanic|latin[oax]|disab\w+|veteran|military|religio\w*|caste|marital|sexual|transgender|lgbt\w*|birth|age|nationality|identify as|underrepresented)\b/i],
  ["salary", /\b(salary|ctc|compensation|pay|remuneration|stipend|lpa)\b/i],
  ["legal", /\b(authori[sz]\w+|visa|sponsor\w*|right to work|(eligible|eligibility|permit|permitted) to work|work permit|citizen\w*|non-?\s?(compete|disclosure|solicit\w*)|nda|agree\w*|consent|acknowledg\w+|certify|confirm|declar\w+|privacy|terms|criminal|convict\w*|background check|conflicts? of interest|relatives?|related to|family member|employed by|(ever|previously|currently) (been )?(employed|worked|contracted)|export control|sanction\w*|government|restrict\w+|years of age|obligations?)\b/i],
  ["relocation", /\b(relocat\w*|commut\w*|on-?site|in[- ]?office|in[- ]person|hybrid|days (a|per) week|travel|shifts?|(working|business) hours|(based|located|reside|residing|living) in|(country|location) .{0,20}\breside)\b/i],
];

export const kindOf = (text: string): Question["kind"] => KINDS.find(([, pattern]) => pattern.test(text))?.[0] ?? "unknown_question";

/** The form fields the confirmed profile already answers. */
export function isKnownDetail(label: string, field = ""): boolean {
  return ["first_name", "last_name", "email", "phone", "resume", "cover_letter"].includes(field)
    || (label.length <= 40 && /^(your )?(linkedin|github|personal website|website|portfolio)\b/i.test(label.trim()));
}

/** Greenhouse publishes each job's form. Reading it sends nothing about the owner. */
export function readGreenhouse(listing: any): Question[] {
  const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
  const questions: Question[] = [];
  const add = (item: any, kind?: Question["kind"]) => {
    const text = clean(item?.label);
    const fields = list(item?.fields).filter((field) => field?.type !== "input_hidden");
    const field = fields[0];
    if (!text || (item.fields && !field) || isKnownDetail(text, field?.name)) return;
    const options = list(field?.values ?? item.answer_options).map((option) => clean(option?.label)).filter(Boolean);
    const type = String(field?.type ?? item.type ?? "");
    questions.push({
      kind: kind ?? kindOf(text),
      text: type === "input_file" ? `${text} (upload a file)` : text,
      required: item.required === true, choices: options.length ? [...new Set(options)] : null, multiple: type.includes("multi_select"),
    });
  };
  [...list(listing.questions), ...list(listing.location_questions)].forEach((item) => add(item));
  list(listing.compliance).flatMap((part) => list(part?.questions)).forEach((item) => add(item, "demographic"));
  list(listing.demographic_questions?.questions).forEach((item) => add(item, "demographic"));
  if (list(listing.data_compliance).some((rule) => Object.entries(rule ?? {}).some(([key, value]) => /^requires_.*consent$/.test(key) && value === true))) {
    questions.push({ kind: "legal", text: "Do you agree to the company storing and using your application data?", required: true, choices: ["Yes", "No"], multiple: false });
  }
  return questions;
}

/** A starting point for the owner to check. Anything not in the confirmed profile or preferences stays empty. */
export function suggest(question: Question, facts: Facts, earlier: string | null): string | null {
  const { text, kind, choices } = question;
  if (kind === "legal") return null;
  let answer = earlier;
  if (kind === "salary" && /\b(expect\w*|desired|target)\b/i.test(text) && !/\b(current|usd|eur|gbp|hourly)\b|[$€£]/i.test(text) && facts.ctcMinLpa && facts.ctcMaxLpa) {
    answer ??= `₹${facts.ctcMinLpa}–${facts.ctcMaxLpa} LPA, negotiable`;
  }
  if (kind === "unknown_question" && /\bnotice period\b/i.test(text) && facts.noticeDays !== null) answer ??= `${facts.noticeDays} days`;
  if (kind === "unknown_question" && /\bcurrent (company|employer|organi[sz]ation)\b/i.test(text) && !/\b(title|role|why|how)\b/i.test(text)) answer ??= facts.employer;
  if (!answer || !choices) return answer;
  return answer.split("\n").every((part) => choices.includes(part)) ? answer : null;
}

/** "Acme Pvt. Ltd.: Mar 2024 – Present" names the current employer. */
export function currentEmployer(facts: unknown): string | null {
  const texts = Array.isArray(facts) ? facts.map((fact) => String(fact?.text ?? "")) : [];
  const found = texts.flatMap((text) => /^([^:]{2,120}): .*[–-]\s*Present$/i.exec(text)?.[1] ?? []);
  return found.length === 1 ? found[0]! : null;
}

const clean = (value: unknown) => String(value ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1000);
