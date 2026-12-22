# Loading a hospital's doctors from its list

Admin → Hospital lists. For a hospital with more doctors than anyone wants to add one by one. Admins only (`public.app_admins`); the hospital sends the list, one of us loads it.

## How to

1. **Find the hospital.** It must be a live clinic page in Mexico.
2. **Paste its list** from the spreadsheet, headings included, or one name per line. We read the name, the specialty and the cédula. Phones, e-mails and every other column are left out, and the page says which.
3. **Check the list.** A dry run: nothing is saved. Each doctor lands in one group:

| Group | What it means | Chosen for you? |
|---|---|---|
| Found | One profile, with the same cédula, or the same full name plus the hospital's own directory or a Doctoralia address there | Yes |
| Same name | One profile with this name and nothing else to go by | No: open it and check |
| Pick one | Several profiles, a similar name, or a cédula on a profile with another name or city | No |
| Not on the site | Nobody like it | No: choose "Make a new profile" if you want one |
| Held back | Their profile is hidden or not reviewed yet | Can't be loaded; settle that first |
| Already at this hospital | Listed, or asked | Nothing to do |

4. **Say who sent the list and load it.** The page says how many are listed, asked and made before you confirm.
5. **Open the hospital's page.** Doctors show under their specialty. **Undo** takes one load back.

"Use the directory we already hold" fills the box from the hospital's own directory where we have its written permission to read it ([sources](sources/README.md)). It is a way to try the dry run before the hospital sends its list.

## Rules (`0096_hospital_lists.sql`)

- **A name alone never matches by itself** ([ADR 0004](adr/0004-matching-and-freshness.md)). Measured on 21 Dec 2026 with the directories of three hospitals (302 doctors): 249 names matched exactly one profile, and 8 of those were another doctor's record. The page would have chosen 241, none of them those 8.
- **A doctor who runs their own profile is asked** and shows on the page once they accept. Everyone else shows at once, as when a clinic adds them.
- **Listing a doctor gives the hospital nothing to edit.** Only a profile made from the list is the hospital's to edit, until its doctor claims it (`0095`).
- **New profiles** use the hospital's address and phone and have no languages. They are bare: fill them in before sending a doctor their claim link.
- **Never** an account, an owner, an e-mail, or a second profile for a name that has one, unless you saw it and said it is somebody else. A hidden profile's name is always refused.
- **Undo** removes the links it made and hides the profiles it made. Links made again by hand, doctors who said yes, and claimed profiles stay.
- **What we keep:** who was linked or made, by whom, when, and who sent the list, under a UUIDv7 run ID (`hospital_lists`, `hospital_list_rows`). Not the list, the rows left out, or the cédulas in it.
- **Limits:** 400 rows a load and 400 doctors a hospital. A clinic without a loaded list keeps the limit of 100.

Before messaging opens for a hospital, settle who reads what: under [ADR 0022](adr/0022-messaging-every-doctor-every-patient.md) every doctor linked to a clinic reads every patient there ([M27](open-questions.md)).

## Where

`src/components/admin/HospitalListPanel.tsx` (page), `src/lib/hospitalListRules.ts` (reading the list, first choices), `src/lib/hospitalList.ts` (calls).

```bash
npx tsx scripts/hospital-list-selftest.ts   # reading lists, specialties, choices; no network
bash supabase/tests/clinic-teams/run.sh     # the matching, the load and the undo in a throwaway Postgres
```
