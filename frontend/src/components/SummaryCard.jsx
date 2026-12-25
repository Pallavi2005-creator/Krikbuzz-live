export default function SummaryCard({ summary }) {
  if (!summary) return null;
  return (
    <section className="card summary" aria-labelledby="summary-title">
      <h2 id="summary-title">{summary.innings === 1 ? 'First' : 'Second'} innings summary <span className="muted">Match {summary.gameNo}</span></h2>
      <p>{summary.summary}</p>
      <ul>{summary.highlights?.map((h) => <li key={h}>{h}</li>)}</ul>
    </section>
  );
}
