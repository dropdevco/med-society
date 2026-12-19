# Claim verification: how we decide who owns a listing

Owning a listing means editing what patients read about a doctor and receiving their messages. A wrong approval hands that to an impostor, so every claim is reviewed by a person in **/admin → Claims**. Nothing is granted automatically (migration `0047_claim_verification.sql`), unless auto-approval is switched on: see [Auto-approval](#auto-approval-accepted-not-switched-on) below.

## What the claimant sends

| Role | Always | Plus |
|---|---|---|
| Doctor, Mexican listing | Legal name, phone, government photo ID | Cédula profesional number + photo of the cédula or the SEP constancia |
| Doctor, US listing | same | NPI (checksum-validated) + state licence number and state + licence document |
| Clinic owner / legal representative | same | Business document in the clinic's name (constancia de situación fiscal, COFEPRIS aviso / licencia sanitaria, business licence); RFC optional |
| Authorised staff | same | Letter signed by the doctor or owner. Approval grants **staff**, not owner |

Documents live in the private `claim-documents` bucket. Only app admins can open them, through five-minute links in the Claims tab. Never download them to shared drives or forward them by email.

## The three checks (the database refuses an approval without them)

1. **The ID is genuine and shows the legal name.** Compare it with the name on the cédula, licence or business document.
2. **The credential is real.**
   - Cédula: search the name at [SEP](https://www.cedulaprofesional.sep.gob.mx/cedula/presidencia/indexAvanzada.action). The number, the name and a medical degree must match.
   - NPI: open the NPPES link in the claim. The name, the specialty and the state must match.
   - Licence: the state board link in the claim (TX, CA, NM, AZ).
   - Business: the document is in the clinic's name and the address matches the listing.
3. **The clinic confirms it.** Call or WhatsApp the phone **already on the listing**, or write to the email already on it. Never use a number the claimant gave you for this. Ask for the person by name.

Why the third check matters: cédulas are public. Anyone can look up a doctor's cédula on SEP and photograph a borrowed ID. Only the clinic's own line ties the person to this listing.

If the listing has no phone or email, or the number is dead, you may approve without check 3. You must then write an internal note (at least 20 characters) saying what you did instead, for example a video call with the doctor holding their cédula, or the clinic's website listing the claimant.

## Signals the queue shows

The database computes these when a claim is submitted, and again when you open it. They are hints, not proof.

- **Strong:** the account email equals the listing email. The account email is on the clinic website's own domain (not Gmail or Hotmail).
- **Useful:** the phone given equals the listing phone. The cédula matches our identity registry for this listing's doctor.
- **Red flags:** the cédula belongs to a *different* doctor in our registry. The listing already has an owner. Several people are claiming the same listing. The account has other claims or earlier rejections. The account is less than a day old. The legal name does not resemble the listing's doctor.

## Decisions

- **Approve:** needs all three checks, or checks 1 and 2 plus a written reason for skipping check 3. The claimant becomes owner (staff, for an authorised manager).
- **Ask for more:** write what you need (for example "a clearer photo of your INE" or "we could not reach the clinic at 656…; when can we call?"). The claimant sees your message on /dashboard and /claim and answers there. Only a claim back in *To review* can be approved.
- **Reject:** write the reason; the claimant reads it. They can submit a new claim after 30 days.

If a listing already has an owner, approving a second claim adds a co-owner. Contact the existing owner first.

## E-mails

Every step is e-mailed through GHL (`api/claim-notify.ts`, migration `0048_claim_emails.sql`). Claimant e-mails are bilingual, with Spanish first for a Mexican listing:

| When | To | Says |
|---|---|---|
| Claim submitted (or answered after "ask for more") | Claimant | We received it; we check your ID, your credential at the registry, and call the clinic at the listing's phone; 1–3 business days; link to the claim's status |
| same | Team (`CLAIM_NOTIFY_TO`) | A claim is waiting, with a link to /admin?tab=claims. Never the documents |
| Ask for more | Claimant | Your message, and a link to answer and upload |
| Approved (by a person or by the rules) | Claimant | Congratulations; links to the listing and the dashboard; first steps: photos, contact details, plans |
| Every day at 15:00 UTC, if any claim is waiting for review | Team (`CLAIM_NOTIFY_TO`) | Each waiting claim (listing, name, days waiting, the rules' verdict), oldest first; nothing is sent when the queue is empty |
| Auto-approved | Team (`CLAIM_NOTIFY_TO`) | "New doctor approved", instead of "a claim is waiting"; look at the ID, then audit or undo it in /admin?tab=claims |
| The rules could not approve it (only with `CLAIM_AUTO_APPROVE=on`) | Team (`CLAIM_NOTIFY_TO`) | "Claim needs you", with the reasons, instead of "a claim is waiting" |
| Rejected | Claimant | Your reason, and that they may try again after 30 days |

The database queues each e-mail in the same transaction as the decision, so none is lost. The page sends it right away, and a daily cron sends anything left over. Each claim's **E-mails** section in the queue shows what was sent and any GHL error.

## Auto-approval (accepted, not switched on)

[ADR 0024](adr/0024-claim-auto-approval.md), migration `0081_claim_auto_approval.sql` (not applied), rules in `shared/claimRules.ts`.

When every rule passes, the claim is approved without a person: a Mexican doctor's claim whose cédula is the one on file for the listing's registry doctor (and no one else's), whose legal name contains that doctor's full name, and whose confirmed sign-in e-mail **is** the listing's e-mail or is on the listing website's own domain (not Gmail and the like, not Doctoralia or Facebook, not an address or domain shared by more than three listings). Owner and staff claims, US claims any claim a person already rejected or asked more about, and any claim with a red flag always come here.

| `CLAIM_AUTO_APPROVE` | What happens |
|---|---|
| unset or `off` (default) | Nothing. Every claim waits for a person |
| `shadow` | Each submitted claim is judged and the verdict recorded; nothing is granted. The claim shows what the rules would have done |
| `on` | Claims that pass are approved at once, up to `CLAIM_AUTO_DAILY_CAP` (default 10) a day; the rest wait here |

`CLAIM_DOC_READ=on` (separate flag, off) also has Claude read the photo ID and cédula document of a claim that passes every other rule, and holds the claim unless the registry doctor's name is on both, the cédula number matches, and the ID looks like an unedited, unexpired original. Only booleans are kept. It sends ID photos to Anthropic, so the claim form's privacy sentence and the privacy notice must change first (open question E10; drafts below). Needs `ANTHROPIC_API_KEY`. Details in the ADR.

For an auto-approved claim the team gets a "New doctor approved" e-mail and the claim appears under **Auto-approved, to audit**. Open it, look at the photo ID, then **Mark audited**, or **Undo approval** with a reason. Undo removes the claimant's access, everyone they added, their open invitations and any clinic links made since, and puts the claim back in *To review*; it is never auto-approved again, and the claimant hears from you only when you decide it.

Tests: `npx tsx scripts/claim-auto-selftest.ts` (no network) and `bash supabase/tests/claim-auto/run.sh` (throwaway Postgres), and `bash supabase/tests/claim-flow/run.sh` for a whole claim through the real functions: submit, approve, invite, undo, hold, reject, send again.

### Wording for when document reading is on (draft, not live)

The claim form's privacy line (`account.claimDocsPrivacy` in `src/i18n/locales/en.json` and `es.json`) is true today and stays as it is while `CLAIM_DOC_READ` is off. Change it, and the privacy policy, in the same release that turns reading on, never before or after. Both drafts need a lawyer's check (LFPDPPP). They assume zero data retention (ZDR) with Anthropic, decided 17 Dec as the goal: ask Anthropic for it, and switch reading on only once it is approved (open question E10). If it is refused, the policy must say instead that Anthropic keeps the files for up to 30 days. The privacy contact address is still a placeholder.

**Claim form, under the upload fields**

> EN: Documents go to a private store that only our verification team can open. To approve claims faster, an AI service (Anthropic) may read your ID and cédula to check that the name and cédula number match the listing; we keep only whether they matched. Documents are used only to verify this claim.

> ES: Los documentos se guardan en un almacenamiento privado que solo nuestro equipo de verificación puede abrir. Para aprobar las solicitudes más rápido, un servicio de IA (Anthropic) puede leer tu identificación y tu cédula para comprobar que el nombre y el número de cédula coinciden con el perfil; solo guardamos si coincidieron. Los documentos solo se usan para verificar esta solicitud.

**Privacy policy, new paragraph (the page at `PRIVACY_URL`, not in this repository)**

> EN: **Claiming a profile.** When a doctor claims a profile on MedSociety, we ask for a photo ID and their cédula profesional (or degree) to confirm they are the doctor named on it. The files are kept in a private store that only our verification team can open, until 90 days after we decide the claim, or 90 days after the doctor stops replying to a request for more information; if we suspect fraud, for a year. To decide some claims faster, we send these two documents to Anthropic, PBC (United States), which processes them on our behalf and only on our instructions, to read the name, the cédula number and whether the ID looks valid. Anthropic does not keep them after reading them and does not use them to train its models. We keep only the yes-or-no result of each check, not the details read from the document. A claim the system approves is checked again by our team, and any claim can be reviewed by a person if you ask. To exercise your ARCO rights, write to [privacy contact address].

> ES: **Reclamar un perfil.** Cuando un médico reclama un perfil en MedSociety, le pedimos una identificación oficial con foto y su cédula profesional (o título) para confirmar que es el médico del perfil. Los archivos se guardan en un almacenamiento privado que solo nuestro equipo de verificación puede abrir, hasta 90 días después de que resolvemos la solicitud, o 90 días después de que el médico deja de responder a una petición de más información; si sospechamos un fraude, durante un año. Para resolver algunas solicitudes más rápido, enviamos estos dos documentos a Anthropic, PBC (Estados Unidos), que los trata por nuestra cuenta y solo según nuestras instrucciones, para leer el nombre, el número de cédula y si la identificación parece válida. Anthropic no los conserva después de leerlos y no los usa para entrenar sus modelos. Solo guardamos el resultado de sí o no de cada comprobación, no los datos leídos del documento. Una solicitud que el sistema aprueba la vuelve a revisar nuestro equipo, y cualquier solicitud puede revisarla una persona si lo pides. Para ejercer tus derechos ARCO, escribe a [correo de privacidad].

Before using these, check that each sentence is still true: "does not keep them after reading them" holds only once Anthropic approves ZDR for our account, and then the server-side fallback in `api/_claimDocs.ts` (`fallbacks: 'default'`) should come out, so a declined document goes to a person and never to a model outside ZDR; "does not use them to train its models" depends on Anthropic's commercial terms for our account (E10); the retention periods match `_claim_document_expired` in migration 0081; "checked again by our team" depends on the audit list being worked; "only the two documents" matches `claim_auto_documents` (government ID and cédula files only).

## Document retention

Photo IDs and cédula documents are deleted 90 days after a claim stops needing them (migration 0081, section 6; decided 17 Dec):

| Claim | Documents deleted |
|---|---|
| Approved or rejected | 90 days after the decision |
| Needs info, or incomplete | 90 days after the last activity (the claimant went quiet; a new upload counts as activity) |
| Pending | Never: it is waiting for us, not the claimant |

Two things keep them longer. An auto-approval nobody has audited yet keeps its documents until it is audited. **Keep a year** under Documents in the claim (a reason is required) keeps them as evidence, for example on suspected fraud; undoing an auto-approval does the same automatically. **Stop keeping** ends it.

The daily `?job=cleanup` cron in `api/claim-notify.ts` deletes the files through the Storage API, then the rows. Only the claim, its decisions and its history remain; the history says how many files went and when, and the claim shows "Deleted <date>: retention period ended". It is off until `CLAIM_DOC_CLEANUP` is set in Vercel: `dry` reports how many are due without deleting anything (run it first), `on` deletes. It does not need the GHL token. The privacy policy must state the same periods (drafts above).

## Not built yet

- The privacy notice does not yet cover ID documents or their retention (LFPDPPP). Publish it before `CLAIM_DOC_CLEANUP` or `CLAIM_DOC_READ` go on.
- Nothing calls SEP or NPPES automatically. The reviewer checks by hand.
