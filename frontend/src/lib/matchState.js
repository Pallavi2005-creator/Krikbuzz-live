/** Match state as a pure reducer over server messages. Balls are applied once each, by seq. */
import { agrees, applyBall } from './scorecard.js';

export const FEED_LIMIT = 60;
const CHAT_LIMIT = 100;

export const initialState = {
  match: null, scorecard: null, lastSeq: null, balls: [], // newest first
  window: null, lockedOver: null, leaderboard: [], leaderboardGame: null, scoredCount: 0,
  chat: null, summary: null, needsScorecard: false, // null chat: not loaded yet
};

const newer = (a, b) => !b || a.gameNo > b.gameNo || (a.gameNo === b.gameNo && a.innings >= b.innings);

export function reduce(state, message) {
  switch (message.type) {
    case 'snapshot':
      return {
        ...state,
        match: message.match, scorecard: message.scorecard, lastSeq: message.seq, balls: [...message.balls].reverse(),
        window: message.predictionWindow, lockedOver: null,
        leaderboard: message.leaderboard, leaderboardGame: message.match.gameNo,
      };
    case 'ball': return addBall(state, message);
    case 'commentary':
      return { ...state, balls: state.balls.map((b) => (b.seq === message.seq ? { ...b, commentary: message.text, commentarySource: message.source } : b)) };
    case 'prediction_window':
      return message.status === 'locked' ? { ...state, lockedOver: message } : { ...state, window: message };
    case 'leaderboard':
      return {
        ...state, leaderboard: message.leaderboard, leaderboardGame: message.gameNo,
        scoredCount: state.scoredCount + 1, // tells the prediction card to refresh its results
      };
    case 'chat': return { ...state, chat: mergeChat(state.chat ?? [], [message]) };
    case 'chat_history': return { ...state, chat: mergeChat(state.chat ?? [], message.messages) };
    case 'innings_end':
      return message.summary && newer(message, state.summary) ? { ...state, summary: message } : state;
    case 'scorecard': // asked for after a mismatch; useless if a ball arrived meanwhile
      return message.scorecard.lastSeq === state.lastSeq ? { ...state, scorecard: message.scorecard, needsScorecard: false } : state;
    case 'match': return state.match ? { ...state, match: { ...state.match, simulator: message.match.simulator } } : state;
    default: return state;
  }
}

function addBall(state, { type: _type, scorecard: line, storedAt: _storedAt, ...ball }) {
  if (state.lastSeq !== null && ball.seq <= state.lastSeq) return state; // a repeat after a reconnect
  const next = { ...state, lastSeq: ball.seq, balls: [ball, ...state.balls].slice(0, FEED_LIMIT) };
  if (line) {
    const scorecard = applyBall(state.scorecard, ball, line);
    next.scorecard = scorecard;
    next.needsScorecard = !agrees(scorecard, line);
    next.match = state.match && {
      ...state.match, lastSeq: ball.seq, gameNo: scorecard.gameNo, status: scorecard.status,
      currentInnings: scorecard.currentInnings, target: scorecard.target, result: scorecard.result,
    };
  }
  if (state.leaderboardGame !== null && ball.gameNo !== state.leaderboardGame) {
    next.leaderboard = [];
    next.leaderboardGame = ball.gameNo;
  }
  return next;
}

function mergeChat(current, incoming) {
  const byId = new Map([...current, ...incoming].map((m) => [m.id, m]));
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-CHAT_LIMIT);
}

export const currentInnings = (scorecard) => scorecard?.innings.find((i) => i.innings === scorecard.currentInnings) ?? scorecard?.innings.at(-1) ?? null;

/**
 * Balls until predictions for the open over lock, which is when its first ball is bowled.
 * Null when the over belongs to a new innings or match: it locks when that starts.
 */
export function ballsUntilLock(window, scorecard) {
  if (window?.status !== 'open' || !scorecard) return null;
  if (window.gameNo !== scorecard.gameNo || window.innings !== scorecard.currentInnings || scorecard.status !== 'live') return null;
  const innings = currentInnings(scorecard);
  return innings ? Math.max(1, (window.over - 1) * 6 - innings.legalBalls + 1) : null;
}
