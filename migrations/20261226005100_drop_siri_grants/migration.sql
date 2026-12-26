-- The capability `siri` became `actions` before any client offered it. No
-- deployment can declare `siri` any more and `hatch app native revoke` does
-- not know it, so its grants could only stay unseen. They do not become
-- grants of `actions`: the user allows that once an App declares it.
DELETE FROM "app_native_grants" WHERE "capability" = 'siri';
