//! A secret split over several credential records, for stores whose records
//! hold less than a session token can be: the Windows Credential Manager
//! keeps at most 2,560 bytes in a generic credential's blob, and a token may
//! be 8 KiB (`instance::valid_token`).
//!
//! Record 0, the head, starts with the number of parts and the slot that
//! holds the rest (`3.1\n`), then the first part. The rest are in one of two
//! slots of tail records, and a new secret is written to the slot the head
//! does not name: its tails first, then the head, which commits it. A write
//! that fails leaves the secret before it whole, and a reader never joins
//! one secret's head to another's tails. Cleaning up the slot left behind
//! comes after the commit, and its failure does not undo it.

/// The most parts one secret may take.
pub const MAX_RECORDS: usize = 4;

/// The slots of tail records.
const SLOTS: usize = 2;

/// Every record index a secret may use: the head, then each slot's tails.
pub const ALL_RECORDS: usize = 1 + SLOTS * (MAX_RECORDS - 1);

/// Records of one secret in a store, by index ([`ALL_RECORDS`] of them).
pub trait Records {
    fn read(&self, index: usize) -> Result<Option<Vec<u8>>, String>;
    fn write(&self, index: usize, blob: &[u8]) -> Result<(), String>;
    /// Removes a record; one that is not there is removed.
    fn remove(&self, index: usize) -> Result<(), String>;
}

/// The record index of part `part` (1..) in `slot`.
fn tail(slot: usize, part: usize) -> usize {
    1 + slot * (MAX_RECORDS - 1) + (part - 1)
}

/// `secret` cut into parts of at most `capacity` bytes each, the first
/// behind the head naming `slot`.
fn split(secret: &[u8], capacity: usize, slot: usize) -> Result<Vec<Vec<u8>>, String> {
    if secret.is_empty() {
        return Err("an empty secret".into());
    }
    for count in 1..=MAX_RECORDS {
        let header = format!("{count}.{slot}\n");
        if capacity <= header.len() {
            break;
        }
        let room = capacity - header.len() + capacity * (count - 1);
        if secret.len() > room {
            continue;
        }
        let first = (capacity - header.len()).min(secret.len());
        let mut records = vec![[header.as_bytes(), &secret[..first]].concat()];
        records.extend(secret[first..].chunks(capacity).map(<[u8]>::to_vec));
        // A secret that fits in fewer records than counted would have been
        // cut at the smaller count.
        debug_assert_eq!(records.len(), count);
        return Ok(records);
    }
    Err(format!(
        "a secret of {} bytes does not fit in {MAX_RECORDS} records of {capacity} bytes",
        secret.len()
    ))
}

/// How many parts the head says the secret takes, the slot of the rest,
/// and the head's own part.
fn head(record: &[u8]) -> Option<(usize, usize, &[u8])> {
    let newline = record.iter().position(|&b| b == b'\n')?;
    let (count, slot) = std::str::from_utf8(&record[..newline])
        .ok()?
        .split_once('.')?;
    if count.starts_with('0') || slot.len() != 1 {
        return None;
    }
    let count: usize = count.parse().ok()?;
    let slot: usize = slot.parse().ok()?;
    if !(1..=MAX_RECORDS).contains(&count) || slot >= SLOTS {
        return None;
    }
    Some((count, slot, &record[newline + 1..]))
}

/// The secret kept, `None` when there is none; an error when the store
/// fails or what it holds does not fit together.
pub fn load(records: &dyn Records) -> Result<Option<Vec<u8>>, String> {
    let Some(first) = records.read(0)? else {
        return Ok(None);
    };
    let (count, slot, part) = head(&first).ok_or("the saved session is unreadable")?;
    let mut secret = part.to_vec();
    for part in 1..count {
        match records.read(tail(slot, part))? {
            Some(bytes) if !bytes.is_empty() => secret.extend_from_slice(&bytes),
            _ => return Err("the saved session is incomplete".into()),
        }
    }
    if secret.is_empty() {
        return Err("the saved session is unreadable".into());
    }
    Ok(Some(secret))
}

/// Keeps `secret` in records of at most `capacity` bytes. An error means
/// it was not kept, and the secret before it still is; once the head is
/// written it is kept, whatever cleaning up after it meets.
pub fn store(records: &dyn Records, secret: &[u8], capacity: usize) -> Result<(), String> {
    // The slot the secret kept now does not use; a head that cannot be
    // read names none.
    let current = records
        .read(0)?
        .as_deref()
        .and_then(head)
        .map(|(_, slot, _)| slot);
    let slot = current.map_or(0, |slot| (slot + 1) % SLOTS);
    let parts = split(secret, capacity, slot)?;
    for (part, bytes) in parts.iter().enumerate().skip(1) {
        records.write(tail(slot, part), bytes)?;
    }
    records.write(0, &parts[0])?;
    // Kept. What the secret before it, or a longer one in this slot, left.
    let stale = (1..MAX_RECORDS)
        .filter_map(|part| current.map(|current| tail(current, part)))
        .chain((parts.len()..MAX_RECORDS).map(|part| tail(slot, part)));
    for index in stale {
        if let Err(error) = records.remove(index) {
            log::warn!("hatch: a record the session no longer uses stays: {error}");
        }
    }
    Ok(())
}

/// Removes the secret: the head first, whose removal is the answer.
/// Without the head the rest is never read, so a tail that stays only
/// logs; a head that stays keeps every tail, and the secret readable.
pub fn erase(records: &dyn Records) -> Result<(), String> {
    records.remove(0)?;
    for index in 1..ALL_RECORDS {
        if let Err(error) = records.remove(index) {
            log::warn!("hatch: a record of a removed session stays: {error}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::BTreeMap;

    const CAPACITY: usize = 2560;

    /// Records in memory; the `fail_write`th write from now fails, and so
    /// does every removal while `fail_removes` is set, and the removal of
    /// record `fail_remove`.
    #[derive(Default)]
    struct Memory {
        records: RefCell<BTreeMap<usize, Vec<u8>>>,
        fail_write: Cell<Option<usize>>,
        fail_removes: Cell<bool>,
        fail_remove: Cell<Option<usize>>,
    }

    impl Records for Memory {
        fn read(&self, index: usize) -> Result<Option<Vec<u8>>, String> {
            assert!(index < ALL_RECORDS);
            Ok(self.records.borrow().get(&index).cloned())
        }
        fn write(&self, index: usize, blob: &[u8]) -> Result<(), String> {
            assert!(index < ALL_RECORDS && blob.len() <= CAPACITY);
            match self.fail_write.get() {
                Some(0) => {
                    self.fail_write.set(None);
                    return Err("the store refused".into());
                }
                Some(n) => self.fail_write.set(Some(n - 1)),
                None => {}
            }
            self.records.borrow_mut().insert(index, blob.to_vec());
            Ok(())
        }
        fn remove(&self, index: usize) -> Result<(), String> {
            if self.fail_removes.get() || self.fail_remove.get() == Some(index) {
                return Err("the store refused".into());
            }
            self.records.borrow_mut().remove(&index);
            Ok(())
        }
    }

    fn token(len: usize, seed: u8) -> Vec<u8> {
        (0..len)
            .map(|i| b'a' + ((i as u8).wrapping_add(seed) % 26))
            .collect()
    }

    #[test]
    fn a_token_round_trips_at_every_size_up_to_the_limit() {
        let records = Memory::default();
        for len in [
            1,
            100,
            CAPACITY - 4,
            CAPACITY - 3,
            CAPACITY,
            CAPACITY * 2,
            8192,
            50,
        ] {
            let secret = token(len, len as u8);
            store(&records, &secret, CAPACITY).unwrap();
            assert_eq!(load(&records).unwrap().unwrap(), secret, "{len}");
        }
        // A short secret leaves nothing of the long ones before it.
        assert_eq!(records.records.borrow().len(), 1);
        assert_eq!(split(&[b'x'; 8192], CAPACITY, 0).unwrap().len(), 4);
        assert_eq!(split(&[b'x'; CAPACITY - 4], CAPACITY, 0).unwrap().len(), 1);
    }

    #[test]
    fn too_long_or_empty_secrets_are_refused() {
        assert!(split(&[b'x'; CAPACITY * 4], CAPACITY, 0).is_err());
        assert!(split(b"", CAPACITY, 0).is_err());
    }

    /// Whichever write fails, the secret before is read whole, never a mix
    /// of the two.
    #[test]
    fn a_write_that_fails_keeps_the_secret_before() {
        let before = token(7000, 1);
        let after = token(6000, 2);
        let parts = split(&after, CAPACITY, 1).unwrap().len();
        for failing in 0..parts {
            let records = Memory::default();
            store(&records, &before, CAPACITY).unwrap();
            records.fail_write.set(Some(failing));
            assert!(store(&records, &after, CAPACITY).is_err(), "{failing}");
            assert_eq!(load(&records).unwrap().unwrap(), before, "{failing}");
            // And the next write goes through.
            store(&records, &after, CAPACITY).unwrap();
            assert_eq!(load(&records).unwrap().unwrap(), after, "{failing}");
        }
    }

    #[test]
    fn a_kept_secret_is_kept_though_cleaning_up_fails() {
        let records = Memory::default();
        store(&records, &token(7000, 1), CAPACITY).unwrap();
        records.fail_removes.set(true);
        let after = token(100, 2);
        store(&records, &after, CAPACITY).unwrap();
        assert_eq!(load(&records).unwrap().unwrap(), after);
        // What stayed behind is never read, and goes with the next write.
        records.fail_removes.set(false);
        store(&records, &after, CAPACITY).unwrap();
        assert_eq!(records.records.borrow().len(), 1);
    }

    #[test]
    fn erasing_is_decided_by_the_head() {
        let records = Memory::default();
        store(&records, &token(7000, 1), CAPACITY).unwrap();
        store(&records, &token(7000, 2), CAPACITY).unwrap();
        // A head that stays: not erased, and the secret still whole.
        records.fail_remove.set(Some(0));
        assert!(erase(&records).is_err());
        assert_eq!(load(&records).unwrap(), Some(token(7000, 2)));
        // A tail that stays: erased, since nothing reads it any more; the
        // others still go.
        let first_tail = *records.records.borrow().keys().nth(1).unwrap();
        records.fail_remove.set(Some(first_tail));
        erase(&records).unwrap();
        assert_eq!(load(&records).unwrap(), None);
        assert_eq!(
            records.records.borrow().keys().copied().collect::<Vec<_>>(),
            vec![first_tail]
        );
    }

    #[test]
    fn records_that_do_not_fit_together_read_as_an_error() {
        let records = Memory::default();
        store(&records, &token(6000, 1), CAPACITY).unwrap();
        // A part missing.
        let last = *records.records.borrow().keys().last().unwrap();
        records.records.borrow_mut().remove(&last);
        assert!(load(&records).is_err());
        for bad in [
            &b"x"[..],
            b"1\nx",
            b"0.0\nx",
            b"5.0\nx",
            b"01.0\nx",
            b"1.2\nx",
            b"1.00\nx",
            b".0\nx",
            b"-1.0\nx",
            b"1.0\n",
        ] {
            let records = Memory::default();
            records.records.borrow_mut().insert(0, bad.to_vec());
            assert!(load(&records).is_err(), "{bad:?}");
        }
    }
}
