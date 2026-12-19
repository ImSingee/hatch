//! A secret split over several credential records, for stores whose records
//! hold less than a session token can be: the Windows Credential Manager
//! keeps at most 2,560 bytes in a generic credential's blob, and a token may
//! be 8 KiB (`instance::valid_token`).
//!
//! Record 0 starts with the number of records and a newline, then the first
//! part; records 1.. hold the rest in order. A writer writes records 1.. before
//! record 0, so a reader that finds record 0 finds every part it names; it
//! then removes records a longer secret left past the new count.

/// The most records one secret may take.
pub const MAX_RECORDS: usize = 4;

/// `secret` cut into records of at most `capacity` bytes each.
pub fn split(secret: &[u8], capacity: usize) -> Result<Vec<Vec<u8>>, String> {
    if secret.is_empty() {
        return Err("an empty secret".into());
    }
    for count in 1..=MAX_RECORDS {
        let header = format!("{count}\n");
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

/// How many records record 0 says the secret takes, and its own part.
pub fn head(record: &[u8]) -> Option<(usize, &[u8])> {
    let newline = record.iter().position(|&b| b == b'\n')?;
    let count: usize = std::str::from_utf8(&record[..newline]).ok()?.parse().ok()?;
    if !(1..=MAX_RECORDS).contains(&count) || record[..newline].starts_with(b"0") {
        return None;
    }
    Some((count, &record[newline + 1..]))
}

/// The secret records 0.. hold, or `None` when they do not fit together.
pub fn join(records: &[Vec<u8>]) -> Option<Vec<u8>> {
    let (count, first) = head(records.first()?)?;
    if records.len() != count || records[1..].iter().any(Vec::is_empty) {
        return None;
    }
    let mut secret = first.to_vec();
    for record in &records[1..] {
        secret.extend_from_slice(record);
    }
    (!secret.is_empty()).then_some(secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAPACITY: usize = 2560;

    #[test]
    fn a_token_round_trips_at_every_size_up_to_the_limit() {
        for len in [
            1,
            100,
            CAPACITY - 2,
            CAPACITY - 1,
            CAPACITY,
            CAPACITY * 2,
            8192,
        ] {
            let token: Vec<u8> = (0..len).map(|i| b'a' + (i % 26) as u8).collect();
            let records = split(&token, CAPACITY).unwrap();
            assert!(records.iter().all(|r| r.len() <= CAPACITY), "{len}");
            assert_eq!(head(&records[0]).unwrap().0, records.len());
            assert_eq!(join(&records).unwrap(), token, "{len}");
        }
        assert_eq!(split(&[b'x'; 8192], CAPACITY).unwrap().len(), 4);
        assert_eq!(split(&[b'x'; CAPACITY - 2], CAPACITY).unwrap().len(), 1);
    }

    #[test]
    fn too_long_or_empty_secrets_are_refused() {
        assert!(split(&[b'x'; CAPACITY * 4], CAPACITY).is_err());
        assert!(split(b"", CAPACITY).is_err());
    }

    #[test]
    fn records_that_do_not_fit_together_read_as_nothing() {
        let records = split(&[b'x'; 6000], CAPACITY).unwrap();
        // A record missing, or one too many.
        assert!(join(&records[..2]).is_none());
        let mut extra = records.clone();
        extra.push(b"x".to_vec());
        assert!(join(&extra).is_none());
        for bad in [
            &b"x"[..],
            b"0\nx",
            b"5\nx",
            b"01\nx",
            b"\nx",
            b"-1\nx",
            b"1\n",
        ] {
            assert!(join(&[bad.to_vec()]).is_none(), "{bad:?}");
        }
    }
}
