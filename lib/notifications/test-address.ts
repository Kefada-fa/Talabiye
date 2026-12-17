/** RFC 2606 / 6761 names that never receive real mail (example.com/.net/.org, *.test, *.example, *.invalid, localhost). */
export function isTestAddress(to: string): boolean {
  const domain = to.trim().toLowerCase().split("@").pop() ?? "";
  return /^(.+\.)?example\.(com|net|org)$/.test(domain) || /\.(test|example|invalid|localhost)$/.test(domain) || domain === "localhost";
}
