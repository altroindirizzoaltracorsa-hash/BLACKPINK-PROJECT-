/* The 2026 BreakTudo Awards wins.
 *
 * DATA ONLY, same shape as /kca-wins.js and /vma-wins.js. The card is drawn by
 * /vma-wins.js, which exposes window.BUWinCard and draws whatever win it is
 * handed; a win carries its own `show`, so there is no second renderer here.
 *
 *   key  — slug, used for the downloaded filename
 *   cat  — the category
 *   who  — the winner, as it should read on the card
 *   song — optional; omit for a non-song category
 *   note — the line under it. Kept short: set at one size and wrapped.
 *   show — the award, in caps, for the top of the card and the share text
 *   img  — optional picture, drawn full-bleed
 *
 * THE CATEGORIES ARE NAMED IN ENGLISH, and that is a choice rather than an
 * oversight. BreakTudo's ballot and its winner graphics are Portuguese —
 * "ARTISTA FEMININA INTERNACIONAL", "SÉRIE INTERNACIONAL" — and kca-wins.js
 * says to name a category exactly as the ballot does. There was no tension
 * there, because that ballot is in English. Here breaktudo.html's own NOMS
 * list has translated every one of these since September, so matching the
 * ballot would make the win card disagree with the page it is shared from.
 * The Portuguese is in each note instead, where it can be read next to it.
 *
 * TWO OF NINE NOMINATIONS, AND THE OTHER SEVEN ARE NOT LISTED AS LOSSES.
 * Reported to us as "we won these 2", which establishes that the rest did not
 * win and nothing more — no final placement was published to us for any of
 * them. The 4th partial had BLACKPINK 2nd, LISA 2nd, Eyes Closed 3rd, Dracula
 * 2nd, GO 1st, DREAM 5th and BLINKs 6th, but a partial is not a result and
 * reading one as a finish is the mistake PARTIALS' own comment in
 * breaktudo.html warns about. Same rule as the KCA list: a missing entry is
 * "not told", never a loss.
 */
(function () {
  'use strict';

  var SHOW = 'BREAKTUDO AWARDS 2026';

  window.BU_BREAKTUDO_WINS = [
    {
      key: 'jennie-international-female-artist',
      cat: 'International Female Artist',
      who: 'JENNIE',
      note: 'Artista Feminina Internacional. First in all four partial rankings, and first at the end.',
      show: SHOW,
      img: '/vote-jennie.jpg',
    },
    {
      // THE AWARD IS THE SERIES', NOT HERS. BreakTudo's own winner graphic
      // names the show and Netflix under it, so putting JISOO in `who` would
      // hand her a trophy the category did not give her. She is named in the
      // note, which is also how breaktudo.html's NOMS list carries her.
      key: 'boyfriend-on-demand-international-series',
      cat: 'International Series',
      who: '“Boyfriend On Demand”',
      note: 'Série Internacional. The Netflix series JISOO stars in — first in every partial too.',
      show: SHOW,
      img: '/vote-bt-boyfriend.jpg',
    },
  ];
})();
