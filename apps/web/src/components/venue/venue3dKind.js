/**
 * Which 3D scene a venue plan gets, or null for the 2D plan only.
 *   'stadium': cricket, football and hockey grounds (playing area, stands, roofs, floodlights)
 *   'arena':   indoor arenas round a court (kabaddi) or a boxing ring
 *   'hall':    theatres, auditoriums, conference rooms and concerts: a stage or a screen, with seated and/or
 *              standing sections
 *   'stadium' is also the open-air ground for plans with no playing area or stage (feature 'none'), e.g.
 *              festivals and uploaded plans: grass, trees and light towers round the organizer's sections
 * `plan` is the layout data (sections + feature).
 */
export const STADIUM_FEATURES = ['cricket', 'football', 'hockey'];
export const ARENA_FEATURES = ['court', 'ring'];

export function venue3dKind(plan) {
  const kind = plan?.feature?.kind;
  if (STADIUM_FEATURES.includes(kind)) return 'stadium';
  if (ARENA_FEATURES.includes(kind)) return 'arena';
  if (!(plan?.sections || []).length) return null; // nothing to build round
  if (kind === 'stage' || kind === 'screen') return 'hall';
  if (!kind || kind === 'none') return 'stadium';
  return null;
}

/** Words the 3D view uses for the venue and its parts. */
export const VENUE_WORDS = {
  stadium: { venue: 'ground', whole: 'Whole ground', part: 'stand', parts: 'Pavilions', choose: 'Choose a pavilion', view: '3D stadium', loading: 'Loading the 3D stadium' },
  arena: { venue: 'arena', whole: 'Whole arena', part: 'stand', parts: 'Stands', choose: 'Choose a stand', view: '3D arena', loading: 'Loading the 3D arena' },
  hall: { venue: 'hall', whole: 'Whole hall', part: 'section', parts: 'Sections', choose: 'Choose a section', view: '3D hall', loading: 'Loading the 3D hall' },
};

/** VENUE_WORDS for a plan: cricket grounds have pavilions, other grounds have stands. */
export function venueWords(plan) {
  const kind = venue3dKind(plan) || 'stadium';
  const w = VENUE_WORDS[kind];
  const f = plan?.feature?.kind;
  if (kind === 'stadium' && (!f || f === 'none')) return { venue: 'venue', whole: 'Whole venue', part: 'area', parts: 'Areas', choose: 'Choose an area', view: '3D venue', loading: 'Loading the 3D venue' };
  if (kind === 'stadium' && f !== 'cricket') return { ...w, parts: 'Stands', choose: 'Choose a stand' };
  return w;
}
