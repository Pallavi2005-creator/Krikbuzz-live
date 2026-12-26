import { useState } from 'react';
import { useAuth } from '../auth.jsx';
import { Alert } from './ui.jsx';

const EXAMPLES = ['Who is the top scorer?', 'What is the required run rate?', 'Who has taken the most wickets?', 'What happened in the last over?'];
const KEEP = 5;

export default function AskMatch({ matchId, disabled }) {
  const { api } = useAuth();
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function ask(text) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await api(`/matches/${encodeURIComponent(matchId)}/ask`, { method: 'POST', body: { question: text } });
      setAnswers((list) => [{ id: Date.now(), question: text, ...reply }, ...list].slice(0, KEEP));
      setQuestion('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="block" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <p className="muted small-text">Answers use only this match’s scorecard. If it is not in there, you will be told.</p>
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <label className="sr-only" htmlFor="ask-text">Your question</label>
        <input id="ask-text" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="How many sixes so far?" autoComplete="off" disabled={disabled} />
        <button type="submit" disabled={disabled || busy || !question.trim()}>{busy ? 'Asking…' : 'Ask'}</button>
      </form>
      <div className="examples" role="group" aria-label="Example questions">
        {EXAMPLES.map((e) => <button key={e} type="button" className="quiet" disabled={disabled || busy} onClick={() => ask(e)}>{e}</button>)}
      </div>
      <Alert>{error}</Alert>
      <ul className="answers" aria-live="polite">
        {answers.map((a) => (
          <li key={a.id} className={a.refused ? 'refused' : undefined}>
            <b>{a.question}</b>
            <p>{a.answer}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
