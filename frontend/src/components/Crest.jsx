const COLOURS = ['#5cc8d6', '#f4a940'];

/** Team badge: initials on the team's colour. The name is always written next to it. */
export default function Crest({ team, away }) {
  const initials = team.split(/\s+/).map((w) => w[0]).join('').slice(0, 3);
  return <span className="crest" style={{ background: COLOURS[away ? 1 : 0] }} aria-hidden="true">{initials}</span>;
}
