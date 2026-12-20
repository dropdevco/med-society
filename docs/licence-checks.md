# Licence checks and the Verified badge

**Verified** means a named person checked this doctor's licence at Mexico's official registry (SEP), on a recorded date ([ADR 0005](adr/0005-meaning-of-verified.md)). It is free, and no plan, import or copied number sets it.

Who checks: **Emilio, with Carlos as backup** (decided 19 Dec 2026). Both need an admin account (`app_admins`).

## Making a check

1. Open **/admin → Licence checks**. "To check" lists who is waiting; "Check another doctor" finds anyone else.
2. Look the doctor up at [SEP](https://www.cedulaprofesional.sep.gob.mx/cedula/presidencia/indexAvanzada.action), by hand. The number, the name and a medical or dental degree must all belong to this doctor.
3. Save the number, the name as SEP shows it, and what you saw. Your name and the date are saved with it.

Record a failed check too: "someone else" or "not found" takes the badge off if there is one.

**Approving a doctor's claim saves the check by itself**, when the reviewer ticks that the cédula was checked at SEP. Tick it only if you looked.

A wrong check is **withdrawn**, with a reason. It stays on record and stops counting.

## When the badge shows

The latest check that was not withdrawn decides. The badge shows when:

- it matched;
- the listing still has the name it was checked under. Accents, capitals and titles (Dr., Dra.) don't matter. An owner who renames the listing loses the badge until it is checked again, so it can't be handed to another doctor;
- the listing is a doctor's, not a clinic's.

The profile shows the date. Search shows the badge within about 5 minutes.

Only SEP counts today. A US doctor can be approved as owner of a listing but gets no badge; adding a US registry needs a new decision.

## In the database

`licence_checks` (migration 0086) holds the checks; nobody can write to it except through `admin_licence_check_record`, `admin_licence_check_withdraw` and an approved claim. A trigger works out `providers.verified` and `providers.licence_checked_on` from it and overrules anything else that writes them.

Test: `bash supabase/tests/licence-checks/run.sh`

## Going live, in this order

1. Merge the pull request and wait for the site to deploy. The new tab says the migration is missing until step 2.
2. Apply `0086_licence_checks.sql`. It changes no badge by itself.
3. Give Emilio an admin account.
4. Record the checks waiting in "To check", paying customers first. Tell any customer who will lose the badge, with a different message for a clinic.
5. Apply `0087_verified_needs_a_check.sql`. It removes any badge still without a check.

Keep steps 2 to 5 close together: until 0087 runs, a badge that came from a plan still shows, and it disappears early if its owner saves the profile form.
