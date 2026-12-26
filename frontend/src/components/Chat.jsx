import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { clock } from '../lib/format.js';
import { Alert, LoginPrompt, Skeleton } from './ui.jsx';

const MAX = 280;

export default function Chat({ matchId, messages, disabled, onSent }) {
  const { user, api } = useAuth();
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0); // seconds until we may send again
  const list = useRef(null);
  const atEnd = useRef(true);
  const count = messages?.length;

  useEffect(() => {
    if (atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [count, messages]);
  useEffect(() => {
    if (!wait) return undefined;
    const timer = setTimeout(() => {
      setWait(wait - 1);
      if (wait === 1) setError(null);
    }, 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function send(event) {
    event.preventDefault();
    if (!text.trim() || busy || wait) return;
    setBusy(true);
    setError(null);
    try {
      const { message } = await api(`/matches/${encodeURIComponent(matchId)}/chat`, { method: 'POST', body: { text } });
      atEnd.current = true;
      onSent(message);
      setText('');
    } catch (err) {
      setError(err.message); // the draft stays, so it can be edited or sent again
      if (err.status === 429) setWait(err.data.retryAfter ?? 5);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="block chat" aria-labelledby="chat-title">
      <h2 id="chat-title">Fan chat</h2>
      {messages === null && !disabled && <Skeleton label="Loading chat" />}
      {messages === null && disabled && <p className="empty">Chat loads when you are back online.</p>}
      {count === 0 && <p className="empty">No messages yet. Start the conversation.</p>}
      {count > 0 && (
        <ol
          className="chat-list" ref={list} tabIndex={0} aria-label="Messages, newest last"
          onScroll={(e) => { atEnd.current = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight < 40; }}
        >
          {messages.map((m) => (
            <li key={m.id} className={m.userId === user?.id ? 'mine' : undefined}>
              <b>{m.name}</b> <time dateTime={m.createdAt} className="muted small-text">{clock(m.createdAt)}</time>
              <p>{m.text}</p>
            </li>
          ))}
        </ol>
      )}
      {user ? (
        <form onSubmit={send} className="inline-form">
          <label className="sr-only" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX} placeholder="Say something about the match" autoComplete="off" disabled={disabled} />
          <button type="submit" disabled={disabled || busy || wait > 0 || !text.trim()}>{wait ? `Wait ${wait} s` : 'Send'}</button>
        </form>
      ) : <LoginPrompt>to join the chat.</LoginPrompt>}
      <Alert>{error}</Alert>
    </section>
  );
}
