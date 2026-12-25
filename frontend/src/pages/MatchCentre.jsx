import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { useMatch } from '../hooks/useMatch.js';
import { useWide } from '../hooks/useWide.js';
import { createAnnouncer } from '../lib/announcer.js';
import { clock } from '../lib/format.js';
import { currentInnings } from '../lib/matchState.js';
import AdminPanel from '../components/AdminPanel.jsx';
import AskMatch from '../components/AskMatch.jsx';
import BallFeed from '../components/BallFeed.jsx';
import Chat from '../components/Chat.jsx';
import FullScorecard from '../components/FullScorecard.jsx';
import Leaderboard from '../components/Leaderboard.jsx';
import PredictionCard from '../components/PredictionCard.jsx';
import Scoreboard from '../components/Scoreboard.jsx';
import SummaryCard from '../components/SummaryCard.jsx';
import { Skeleton } from '../components/ui.jsx';

const TABS = [['live', 'Live'], ['card', 'Scorecard'], ['predict', 'Predict'], ['chat', 'Chat'], ['ask', 'Ask']];

export default function MatchCentre() {
  const { id } = useParams();
  const [state, store] = useMatch(id);
  const { user } = useAuth();
  const { match, scorecard, status, error } = state;

  useEffect(() => {
    const innings = currentInnings(scorecard);
    document.title = innings ? `${innings.battingTeam} ${innings.runs}/${innings.wickets} (${innings.overs}) · Krikbuzz Live` : 'Match · Krikbuzz Live';
  }, [scorecard]);

  if (!scorecard) return <Waiting error={error} retry={() => store?.retry()} />;

  const isOffline = status !== 'live';
  const panels = {
    live: <><SummaryCard summary={state.summary} /><BallFeed balls={state.balls} /></>,
    card: <FullScorecard scorecard={scorecard} />,
    predict: <><PredictionCard matchId={id} state={state} disabled={isOffline} /><Leaderboard state={state} /></>,
    chat: <Chat matchId={id} messages={state.chat} disabled={isOffline} onSent={(message) => store.dispatch({ type: 'chat', ...message })} />,
    ask: <AskMatch matchId={id} disabled={isOffline} />,
  };
  return (
    <>
      <OfflineBanner status={status} updatedAt={state.updatedAt} retry={store?.retry} />
      <Announcer balls={state.balls} scorecard={scorecard} />
      <Scoreboard match={match} scorecard={scorecard} status={status} lastBall={state.balls[0]} />
      {user?.role === 'admin' && <AdminPanel matchId={id} match={match} onChange={(m) => store.dispatch({ type: 'match', match: m })} />}
      <Panels panels={panels} />
    </>
  );
}

/** Tabs on a phone, everything side by side on a wide screen. Panels stay mounted, so drafts survive. */
function Panels({ panels }) {
  const wide = useWide();
  const [active, setActive] = useState('live');
  const tabs = useRef(null);

  function onKeyDown(event) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const index = TABS.findIndex(([key]) => key === active);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : step ? (index + step + TABS.length) % TABS.length : null;
    if (next === null) return;
    event.preventDefault();
    setActive(TABS[next][0]);
    tabs.current.children[next].focus();
  }

  return (
    <>
      {!wide && (
        <div className="tabs" role="tablist" aria-label="Match sections" ref={tabs} onKeyDown={onKeyDown}>
          {TABS.map(([key, label]) => (
            <button key={key} type="button" role="tab" id={`tab-${key}`} aria-controls={`panel-${key}`} aria-selected={active === key} tabIndex={active === key ? 0 : -1} onClick={() => setActive(key)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="panels">
        {TABS.map(([key]) => (
          <div key={key} id={`panel-${key}`} className={`panel panel-${key}`} {...(wide ? {} : { role: 'tabpanel', 'aria-labelledby': `tab-${key}`, hidden: active !== key })}>
            {panels[key]}
          </div>
        ))}
      </div>
    </>
  );
}

function Waiting({ error, retry }) {
  if (error?.status === 404) {
    return (
      <section className="card message">
        <h1>Match not found</h1>
        <p>It may have been removed, or the link is wrong.</p>
        <Link to="/" className="button">See matches</Link>
      </section>
    );
  }
  if (error) {
    return (
      <section className="card message" role="alert">
        <h1>Can’t load the match</h1>
        <p>{error.message} We keep trying in the background.</p>
        <button type="button" onClick={retry}>Try now</button>
      </section>
    );
  }
  return (
    <>
      <div className="board"><Skeleton lines={4} label="Loading the scoreboard" /></div>
      <div className="card"><Skeleton lines={6} label="Loading the latest balls" /></div>
    </>
  );
}

function OfflineBanner({ status, updatedAt, retry }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (status === 'offline') {
      setShown(true);
      return undefined;
    }
    const timer = setTimeout(() => setShown(status !== 'live'), status === 'live' ? 0 : 3000); // a quick reconnect needs no banner
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <div role="status">
      {shown && status !== 'live' && (
        <p className="banner">
          {status === 'offline' ? 'Offline' : 'Connection lost, reconnecting'}, last updated {updatedAt ? clock(updatedAt) : 'earlier'}.
          {status !== 'offline' && <button type="button" className="quiet" onClick={retry}>Retry now</button>}
        </p>
      )}
    </div>
  );
}

function Announcer({ balls, scorecard }) {
  const [text, setText] = useState('');
  const [announce] = useState(() => createAnnouncer(setText));
  useEffect(() => announce(balls, scorecard), [announce, balls, scorecard]);
  return <p className="sr-only" aria-live="polite" data-testid="announcer">{text}</p>;
}
