import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.jsx';
import { AuthProvider } from '../src/auth.jsx';
import AskMatch from '../src/components/AskMatch.jsx';
import Chat from '../src/components/Chat.jsx';
import Leaderboard from '../src/components/Leaderboard.jsx';
import PredictionCard from '../src/components/PredictionCard.jsx';
import Scoreboard from '../src/components/Scoreboard.jsx';
import AtTheCrease from '../src/components/AtTheCrease.jsx';
import FullScorecard from '../src/components/FullScorecard.jsx';
import BallFeed, { groupByOver } from '../src/components/BallFeed.jsx';
import { createAnnouncer } from '../src/lib/announcer.js';
import { ballsUntilLock, initialState, reduce } from '../src/lib/matchState.js';
import { safeNext } from '../src/pages/AuthPage.jsx';
import { match, playGame, snapshotAt } from './games.js';

const messages = playGame({ seed: 5 });
const user = { id: 'u1', name: 'Asha', email: 'a@example.com', role: 'fan' };
const token = `x.${btoa(JSON.stringify({ exp: Date.now() / 1000 + 3600 }))}.x`;
const login = (extra = {}) => localStorage.setItem('kb:session', JSON.stringify({ token, user: { ...user, ...extra } }));
const answer = (status, body) => fetch.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });
const show = (ui) => render(<MemoryRouter initialEntries={['/match/demo']}><AuthProvider>{ui}</AuthProvider></MemoryRouter>);
const stateAt = (n) => reduce(initialState, snapshotAt(messages, n));

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ predictions: [], matches: [], messages: [] }) }))));

describe('scoreboard', () => {
  it('shows score, overs, rates, batters, bowler and this over', () => {
    const { scorecard, balls } = stateAt(40);
    show(<><Scoreboard match={match} scorecard={scorecard} status="live" /><AtTheCrease scorecard={scorecard} lastBall={balls[0]} /></>);
    const innings = scorecard.innings[0];
    expect(screen.getByTestId('score')).toHaveTextContent(`${innings.runs}/${innings.wickets}`);
    expect(screen.getByText(innings.overs)).toBeInTheDocument();
    expect(screen.getByText('Yet to bat')).toBeInTheDocument();
    for (const name of innings.atCrease) expect(screen.getByRole('table', { name: 'At the crease' })).toHaveTextContent(name);
    expect(screen.getByRole('table', { name: 'Bowling' })).toHaveTextContent(balls[0].bowler);
    expect(within(screen.getByRole('list', { name: 'This over' })).getAllByRole('listitem')).toHaveLength(innings.lastOver.length);
    expect(screen.queryByText('Target')).toBeNull();
  });

  it('adds the target and required rate in the chase, then the result', () => {
    const chase = messages.findIndex((m) => m.innings === 2) + 10;
    const { scorecard } = stateAt(chase);
    const { rerender } = render(<Scoreboard match={match} scorecard={scorecard} status="live" />);
    expect(screen.getByText('Target').nextSibling).toHaveTextContent(scorecard.target);
    expect(screen.getByText('Req. rate').nextSibling).toHaveTextContent(scorecard.requiredRunRate.toFixed(2));
    expect(screen.getByText(/^Need \d+ runs? from \d+ balls/)).toBeInTheDocument();
    const over = stateAt(messages.length).scorecard;
    rerender(<Scoreboard match={match} scorecard={over} status="offline" />);
    expect(screen.getByText(over.result)).toBeInTheDocument();
    expect(screen.getByText('Offline')).toBeInTheDocument();
  });

  it('shows both teams, and the first score stays visible in the chase', () => {
    const { scorecard } = stateAt(messages.findIndex((m) => m.innings === 2) + 10);
    render(<Scoreboard match={match} scorecard={scorecard} status="live" />);
    const [first, second] = scorecard.innings;
    expect(screen.getByText(`${first.runs}/${first.wickets}`)).toBeInTheDocument();
    expect(screen.getByTestId('score')).toHaveTextContent(`${second.runs}/${second.wickets}`);
  });

  it('groups the feed by over, and shows earlier overs on request', async () => {
    const { balls } = [...messages.slice(0, 40)].reduce(reduce, initialState);
    const groups = groupByOver(balls);
    expect(groups.flatMap((g) => g.balls)).toEqual(balls);
    expect(groups.map((g) => g.over)).toEqual([...new Set(balls.map((b) => b.over))]);
    render(<BallFeed balls={balls} />);
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Show earlier overs' }));
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(groups.length);
  });

  it('renders the full scorecard, and empty states before the first ball', () => {
    const { scorecard } = stateAt(messages.length);
    const { unmount } = render(<FullScorecard scorecard={scorecard} />);
    expect(screen.getAllByText(/Fall of wickets/).length).toBeGreaterThan(0);
    expect(screen.getByRole('table', { name: `${scorecard.innings[1].battingTeam} batting` })).toBeInTheDocument();
    unmount();
    render(<><FullScorecard scorecard={{ innings: [] }} /><BallFeed balls={[]} /></>);
    expect(screen.getByText(/after the first ball/)).toBeInTheDocument();
    expect(screen.getByText(/No balls yet/)).toBeInTheDocument();
  });
});

describe('predictions', () => {
  it('counts the balls until the open over locks', () => {
    const { scorecard } = stateAt(8);
    const legal = scorecard.innings[0].legalBalls;
    expect(ballsUntilLock({ status: 'open', gameNo: 1, innings: 1, over: 3 }, scorecard)).toBe(12 - legal + 1);
    expect(ballsUntilLock({ status: 'open', gameNo: 2, innings: 1, over: 1 }, scorecard)).toBeNull();
    expect(ballsUntilLock({ status: 'closed' }, scorecard)).toBeNull();
  });

  it('asks visitors to log in', () => {
    show(<PredictionCard matchId="demo" state={stateAt(8)} />);
    expect(screen.getByRole('button', { name: /11 or more/ })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login?next=%2Fmatch%2Fdemo');
  });

  it('saves a pick once, and explains a pick that came too late', async () => {
    login();
    show(<PredictionCard matchId="demo" state={stateAt(8)} />);
    expect(await screen.findByText(/None yet/)).toBeInTheDocument();
    answer(423, { error: 'locked', code: 'PREDICTION_LOCKED' });
    await userEvent.click(screen.getByRole('button', { name: /6 to 10/ }));
    expect(screen.getByRole('alert', { name: '' })).toHaveTextContent(/Too late/);
    answer(201, { prediction: { id: 1, gameNo: 1, innings: 1, over: 3, bucket: '6-10', status: 'pending' } });
    await userEvent.click(screen.getByRole('button', { name: /6 to 10/ }));
    expect(screen.getByRole('button', { name: /6 to 10/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Prediction saved/)).toBeInTheDocument();
    expect(JSON.parse(fetch.mock.lastCall[1].body)).toEqual({ innings: 1, over: 3, bucket: '6-10' });
  });

  it('shows past results with points', async () => {
    login();
    answer(200, { predictions: [{ id: 1, gameNo: 1, innings: 1, over: 1, bucket: '0-5', status: 'scored', actualRuns: 4, points: 10 }] });
    show(<PredictionCard matchId="demo" state={stateAt(8)} />);
    expect(await screen.findByText('+10')).toBeInTheDocument();
  });

  it('highlights me on the leaderboard', () => {
    login();
    const row = (id, name, rank) => ({ userId: id, name, rank, points: 10, correct: 1, predictions: 1 });
    show(<Leaderboard state={{ leaderboard: [row('u2', 'Ravi', 1), row('u1', 'Asha', 2)] }} />);
    expect(screen.getByText('Asha (you)').closest('tr')).toHaveClass('me');
  });
});

describe('chat', () => {
  const chat = (props) => show(<Chat matchId="demo" messages={[]} onSent={vi.fn()} {...props} />);
  const send = async (text) => {
    await userEvent.type(screen.getByLabelText('Message'), text);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  };

  it('has an empty state and a login prompt', () => {
    chat();
    expect(screen.getByText(/No messages yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Log in' })).toBeInTheDocument();
  });

  it('keeps the draft and gives the reason when a message is blocked', async () => {
    login();
    chat();
    answer(422, { error: 'Message blocked by moderation', reason: 'Abusive language is not allowed', category: 'abuse' });
    await send('bad words');
    expect(await screen.findByText('Not sent. Abusive language is not allowed.')).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveValue('bad words');
  });

  it('makes the fan wait after too many messages', async () => {
    login();
    chat();
    answer(429, { error: 'You are sending messages too fast. Try again in 4 s', retryAfter: 4 });
    await send('again');
    expect(await screen.findByRole('button', { name: /Wait [34] s/ })).toBeDisabled();
  });

  it('logs out when the session has ended', async () => {
    login();
    chat();
    answer(401, { error: 'Invalid or expired token' });
    await send('hi');
    expect(await screen.findByText(/session has ended/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Log in' })).toBeInTheDocument();
    expect(localStorage.getItem('kb:session')).toBeNull();
  });
});

describe('ask the match', () => {
  it('asks an example question and marks a refusal', async () => {
    show(<AskMatch matchId="demo" />);
    answer(200, { answer: 'That is not in the scorecard.', refused: true });
    await userEvent.click(screen.getByRole('button', { name: 'Who is the top scorer?' }));
    expect((await screen.findByText('That is not in the scorecard.')).closest('li')).toHaveClass('refused');
  });

  it('says when the server does not answer', async () => {
    show(<AskMatch matchId="demo" />);
    fetch.mockRejectedValueOnce(new TypeError('failed'));
    await userEvent.click(screen.getByRole('button', { name: 'Who is the top scorer?' }));
    expect(await screen.findByText(/server is not answering/)).toBeInTheDocument();
  });
});

describe('app', () => {
  const app = (path) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);

  it('lists matches, or says there are none', async () => {
    app('/');
    expect(screen.getByText('Loading matches')).toBeInTheDocument();
    expect(await screen.findByText(/No matches yet/)).toBeInTheDocument();
  });

  it('logs in and returns to where the fan came from', async () => {
    app('/login?next=/');
    answer(401, { error: 'Invalid email or password' });
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'cricket123');
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByText(/do not match/)).toBeInTheDocument();
    answer(200, { token, user });
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Matches' })).toBeInTheDocument());
    expect(screen.getByText('Asha')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(localStorage.getItem('kb:session')).toBeNull();
  });

  it('never redirects to another site after login', () => {
    expect(['//evil.example', 'https://evil.example', '/\\evil.example', null].map(safeNext)).toEqual(Array(4).fill('/match/demo'));
    expect(safeNext('/match/demo')).toBe('/match/demo');
  });
});

describe('screen reader announcements', () => {
  it('speaks at most every 15 s, but wickets at once', () => {
    const said = [];
    let time = 0;
    const announce = createAnnouncer((t) => said.push(t), { now: () => time });
    let state = initialState;
    for (const m of messages.slice(0, 100)) {
      state = reduce(state, m);
      time += 2500;
      announce(state.balls, state.scorecard);
    }
    const wickets = messages.slice(0, 100).filter((m) => m.isWicket).length;
    expect(said.filter((t) => t.startsWith('Wicket'))).toHaveLength(wickets);
    expect(said.length).toBeLessThanOrEqual(Math.ceil(100 / 6) + wickets);
  });
});
