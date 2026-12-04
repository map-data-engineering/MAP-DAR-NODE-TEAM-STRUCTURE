# MAP Dar es Salaam Node – Team Structure

An editable "Our people" chart for the MAP Dar es Salaam Node, hosted on GitHub Pages.

- **View:** https://map-data-engineering.github.io/MAP-DAR-NODE-TEAM-STRUCTURE/
- **Edit:** https://map-data-engineering.github.io/MAP-DAR-NODE-TEAM-STRUCTURE/?edit

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page |
| `styles.css` | The look of the chart, plus print settings |
| `app.js` | The editor, printing and publishing |
| `team-data.js` | **The team list.** Sections, people and photos. Publishing rewrites this file. |
| `map-dar-node.html` | Old address; redirects to `index.html` |

## Editing the chart

Open the site with `?edit` at the end of the address. A dark toolbar appears at the top.

| To… | Do this |
| --- | --- |
| Add a person | Click the dashed **+ Add person** circle in a section |
| Edit a person | Click their card (name, role, initials, photo, section) |
| Remove a person | Hover the card and click **✕** (you can undo) |
| Move a person | Drag the card to a new place or another section, or change **Section** in the edit form |
| Rename a section, the title, the location or the footer | Click the text and type. Press Enter to finish |
| Add a section | **+ Add section** at the bottom |
| Reorder or delete a section | Use **↑ ↓ ✕** on the section |
| Undo / redo | Toolbar buttons, or Ctrl+Z / Ctrl+Y |
| See it without the edit controls | **Preview** |

Your changes are saved automatically in your browser as a draft. Other people won't see them until you publish.

### Publishing

Click **Publish to GitHub**. The first time, you'll be asked for a GitHub token:

1. Go to GitHub → Settings → Developer settings → **Fine-grained tokens** → *Generate new token*
   (direct link: https://github.com/settings/personal-access-tokens/new).
2. **Resource owner:** `map-data-engineering`.
   **Repository access:** *Only select repositories* → `MAP-DAR-NODE-TEAM-STRUCTURE`.
3. **Permissions → Repository permissions → Contents:** *Read and write*.
4. Generate the token, then paste it into the editor's GitHub settings. Use **Test connection** to check it.

The token is stored only in that browser, so only enter it on your own computer. You may need an
organization owner to approve the token if the organization requires approval.

After publishing, GitHub Pages updates the live site within a minute or two.

**Without a token:** use **More ▸ Download data file**. This gives you a new `team-data.js`. Upload it to the
repository on github.com (*Add file ▸ Upload files*) to replace the old one.

## Printing / PDF

Click **Print / Save as PDF** (bottom-right on the public page, or in the editor toolbar). Choose the paper size
(A4, A3 or Letter) and the orientation. *Auto* picks whichever gives the largest text. The dialog tells you how
much the chart will be scaled. By default the whole chart is fitted on one page. A3 gives the most readable
poster. To get a PDF file, choose **Save as PDF** as the printer in the print window.

Tip: in Chrome or Edge, turn off *Headers and footers* under *More settings* for a cleaner page.

## Turning on GitHub Pages (one-time)

Repository → **Settings ▸ Pages** → *Build and deployment*: **Deploy from a branch**, branch `main`, folder `/ (root)` → Save.

## Editing the data by hand

`team-data.js` is plain JSON after `window.TEAM_DATA =`. Each section looks like this:

```json
{
  "id": "s-ro",
  "title": "Research Officers",
  "members": [
    { "id": "m-kasim", "name": "Kasim", "role": "Data Engineer", "initials": "KA", "photo": "photos/kasim.jpg" }
  ]
}
```

Only `id` and `name` are required. `"leadership": true` marks the section shown in the left-hand column.
`photo` can be a link, a path to an image in the repository, or an embedded image (the editor embeds uploaded photos).
