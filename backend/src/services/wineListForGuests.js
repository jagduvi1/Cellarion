/**
 * What the public menu and its PDF print of a list: its wines with their stock
 * and notes (wineListData.loadWineMap) and the own fields it uses
 * (wineListFieldValues.loadOwnFields).
 *
 * Nobody signs in for these pages, and in a big cellar one reading is a lot of
 * work for MongoDB and for this process, so what guests can ask for at once is
 * bounded here:
 *  - those who open the same list at the same moment get one reading of it;
 *  - at most MAX_AT_ONCE lists are read together, the others wait in line;
 *  - past MAX_WAITING in the line the next one is told to come back.
 * Nothing is kept once it is answered: the next guest gets the list as it is then.
 */
const { loadWineMap } = require('./wineListData');
const { loadOwnFields } = require('./wineListFieldValues');

const MAX_AT_ONCE = 2;
const MAX_WAITING = 50;

const readings = new Map(); // a list as it is stored → the reading its guests share
const line = [];            // the turns of those who wait
let atWork = 0;

async function inTurn(work) {
  if (atWork < MAX_AT_ONCE) atWork++;
  else {
    if (line.length >= MAX_WAITING) throw Object.assign(new Error('Too many wine lists are being read'), { code: 'busy' });
    await new Promise((resolve) => { line.push(resolve); });
  }
  try {
    return await work();
  } finally {
    // The turn goes to the next in line, or is free again.
    if (line.length) line.shift()(); else atWork--;
  }
}

/**
 * @param {Object} wineList  as stored now: a list saved since is another reading
 * @param {{ _id: any, user: any, members?: Array }} cellar  the list's cellar
 * @returns {Promise<{ wineMap: Map, ownFields: Object }>} shared, so read only;
 *   rejects with code 'busy' when MAX_WAITING others are waiting. Callers: the
 *   two public routes (routes/wineListPublic).
 */
function loadForGuests(wineList, cellar) {
  const id = [wineList._id, wineList.__v, Number(wineList.updatedAt)].join('|');
  if (!readings.has(id)) {
    readings.set(id, inTurn(async () => {
      const [wineMap, ownFields] = await Promise.all([loadWineMap(wineList, cellar), loadOwnFields(wineList, cellar)]);
      return { wineMap, ownFields };
    }).finally(() => readings.delete(id)));
  }
  return readings.get(id);
}

module.exports = { loadForGuests, MAX_AT_ONCE, MAX_WAITING };
