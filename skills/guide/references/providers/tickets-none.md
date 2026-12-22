# Tickets: none

No ticket system. The work starts from what the owner gives, or from a ticket file that `asf:create-ticket` wrote.

- Key: a slug of the work's title: lowercase letters, digits and hyphens, at most 30 characters, e.g. `add-subtract`. It must not already be a folder under `work/` or a file in `work/done/`; a new ticket whose slug is taken gets `-2`, `-3`. A folder holding only `ticket.md` is that ticket, not started: its name is the key to use for it.
- `create` runs only on the owner's word in an interactive session; never in an unattended one.

| Verb | How |
|---|---|
| fetch | `<work>/<key>/ticket.md` when the input names a folder that has one (*Grammar* in `formats.md`). Otherwise the input itself: pasted text, or requirement IDs (read each with `asf ref <ID>`). Title: a short summary of it. |
| search | `grep -il '<word>' <work>/*/ticket.md`, once per word that names the thing, never the phrase: "email receipt" would miss "Email a receipt". |
| comment | Nothing. |
| status | Nothing. |
| link PR | Nothing. |
| create | From `asf:create-ticket`: write `<work>/<slug>/ticket.md`; the slug is the key. From any other skill, nothing: the home of work moved elsewhere is its requirement, left `· planned`. With specs off, it is a new draft work folder under a slug key, as *Specs off* in `rules.md` says. |
