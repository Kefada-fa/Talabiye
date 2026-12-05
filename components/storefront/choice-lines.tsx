/** A cart line's restaurant picks ("Bread: Saj", "No onions", "Note: …"). */
export function ChoiceLines({ lines, className = "" }: { lines?: string[] | null; className?: string }) {
  if (!lines || lines.length === 0) return null;
  return (
    <ul className={`flex flex-col text-sm text-sf-muted [overflow-wrap:anywhere] ${className}`}>
      {lines.map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  );
}
