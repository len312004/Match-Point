type StoredObject = Record<string, unknown>;

const isStoredObject = (value: unknown): value is StoredObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const rewriteStoredArray = (key: string, rewrite: (record: StoredObject) => StoredObject) => {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return;
    const records: unknown = JSON.parse(stored);
    if (!Array.isArray(records)) throw new Error('Stored court data is not a list.');

    let changed = false;
    const updated = records.map((record) => {
      if (!isStoredObject(record)) return record;
      const next = rewrite(record);
      if (next !== record) changed = true;
      return next;
    });
    if (changed) localStorage.setItem(key, JSON.stringify(updated));
  } catch (error) {
    console.error(`Unable to rename the default court in ${key}.`, error);
  }
};

const renameCourtOne = (name: unknown) => name === 'Court 1' ? 'Court' : name;

export const migrateDefaultCourtName = () => {
  rewriteStoredArray('match-point-courts', (court) => {
    const name = renameCourtOne(court.name);
    return name === court.name ? court : { ...court, name };
  });
  rewriteStoredArray('match-point-bookings', (booking) => {
    const court = renameCourtOne(booking.court);
    return court === booking.court ? booking : { ...booking, court };
  });
  rewriteStoredArray('match-point-booking-holds', (hold) => {
    const court = renameCourtOne(hold.court);
    return court === hold.court ? hold : { ...hold, court };
  });
  rewriteStoredArray('match-point-open-plays', (session) => {
    const storedSlots = session.slots;
    if (!Array.isArray(storedSlots)) return session;
    const slots = storedSlots.map((slot) =>
      typeof slot === 'string' ? slot.replace(/^Court 1(?=$| ·)/, 'Court') : slot);
    return slots.some((slot, index) => slot !== storedSlots[index])
      ? { ...session, slots }
      : session;
  });
};

export const getDefaultCourtName = (index: number) => index === 0 ? 'Court' : `Court ${index + 1}`;
