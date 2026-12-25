/**
 * The only words an AI commentary line may use, besides the names and facts of its own ball.
 * They express the result and the mood. Anything that describes HOW a ball was bowled or hit,
 * where it went, or what people did or thought is not in our data, so it is not on the list:
 * an unknown word rejects the line and the template stays.
 */
const WORDS = `
a an the and but or so as at by for from in into of off on out over to up with without after before again another any all this that these those there here
it its is are was be been being has have had do does did not no nothing none now then just only still yet too also very more most much one's
he him his they them their we us our you i who what when how if than
can can't cannot could couldn't will won't doesn't isn't didn't hasn't let let's that's it's he's there's what's here's here
ball balls delivery over overs innings match team side score scores total runs run single singles two three four fours five six sixes sixer maximum boundary dot dots
bat batter batting batsman bowler bowling bowled wicket wickets caught lbw stumps timber wide wides no-ball noball no-balls bye byes leg legs extra extras free hit hits
crease strike strikes striking end ends ended ending chase chasing target win wins won need needs needed needing required remaining remain remains left go goes going gone
take takes taking taken get gets getting got add adds adding added pick picks picking collect collects collecting collected grab grabs earn earns find finds finding found score scoring scored
make makes making made give gives giving given gift gifts gifted concede concedes conceded put puts putting bring brings bringing keep keeps keeping kept hold holds holding stay stays staying
come comes coming came walk walks walking head heads heading back away lose loses losing lost fall falls falling fallen depart departs dismissed send sends sending sent
strike rotate rotates rotating rotated claim claims claiming claimed deny denies denied beat beats frustrate frustrates frustrated punish punishes punished pay pays
quiet quietly calm patient patience tidy tight neat simple easy quick quickly nice nicely good great lovely brilliant superb huge big massive mighty small little tiny
joy celebration excitement exciting drama dramatic tension tense nervous nerves pressure relief
boom bang wow oh ah yes what a well there ouch goodness enough moment moments time finally straight reward rewarded reply replies answer answers battle contest duel round
start starts starting started finish finishes finishing finished close closer closes closing board scoreboard tick ticks ticking ticking moving moves move along rolling building builds build
bonus cost costs costly expensive cheap cheaply damage harm waste wasted chance advantage steady solid useful handy welcome valuable precious important crucial vital key
means meaning leaves leaving leave requires require equation win victory defeat glory tie tied result reach reaches reached reaching bring raise raises milestone fifty half-century century hundred
duck next first last final new more early late today today's day show shows bit touch lot plenty something anything everything nobody
gets gone goes strays stray straying error mistake discipline slip loose costly line oversteps overstepping overstepped penalty called call signal given
bowls low launches rope clears races race content composed control share honours honors changes change ends respectable busy vital eases ease
seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty sixty seventy eighty ninety
stuff things thing style serious massive trapped trap traps mind seal seals sealed really absolutely truly again finally certainly simply right clear clearly
much-needed special perfect delight treat blow blows deep trouble game steal steals pinch pinches manage manages managed settle settles respond responds response
one alive hope hopes happens happening progress step steps forward gain gains faces facing count counts counting drops drop down
through against between across while once twice every each both other same time times under few`;

const ALLOWED = new Set(WORDS.split(/\s+/).filter(Boolean));
/** Has a cricket meaning we cannot vouch for, whatever list it came from. */
for (const word of ['slip', 'line', 'between', 'twice', 'beat', 'beats']) ALLOWED.delete(word);

const tokens = (text) => text.toLowerCase().replace(/[’]/g, "'").match(/[\p{L}][\p{L}'-]*/gu) || [];

/** @returns {string | null} the first word that is neither general nor part of the ball's facts */
export function firstUnknownWord(line, facts) {
  const own = new Set(facts.flatMap(tokens));
  for (const token of tokens(line)) {
    const base = token.replace(/'s$|'$/, '');
    const parts = base.split('-').filter(Boolean);
    const known = (w) => ALLOWED.has(w) || own.has(w);
    if (!known(token) && !known(base) && !parts.every(known)) return token;
  }
  return null;
}
