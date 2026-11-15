/**
 * Hides most of an email address or long number, keeping its shape. Used
 * wherever a run's data is shown to an AI or written into a report. In a file
 * of its own so that anything may use it without pulling in Hana's code.
 */
export function maskPersonal(text: string): string {
  return text
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "$1***@$2")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, (m) => (m.replace(/\D/g, "").length >= 7 ? `${"*".repeat(6)}${m.replace(/\D/g, "").slice(-2)}` : m));
}
