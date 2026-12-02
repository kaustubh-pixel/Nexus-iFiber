# ISP CRM (Nexus) — HTML + CSS + JS (Node) | Google Sheet = database

Data ab **Google Sheet** mein rehta hai. Har edit sirf badle hue cell ko likhta hai, poori file kabhi overwrite nahi hoti,
isliye Vercel pe data erase nahi hota. Excel file ki zaroorat nahi.

## Google Sheet ka structure (ek tab = ek project)
- Project tab: header row mein `Project Site No.` hona chahiye (column ka order kuch bhi ho sakta hai, naam match hote hain).
- `Login Creds` tab: `email | Password | Role | Projects | Permissions` (extra columns jaise Notes waise hi rehte hain)
  - Role: `admin` ya `user`
  - Projects: `*` (sab) ya `TATA;Burger King` (sirf ye projects)
  - Permissions: `edit;upload;passwords` ya `none`
  - Admin ko sab projects aur sab rights milte hain. Max 10 users.
  - Yeh sab app ke **Admin panel** se bhi manage hota hai.
- `Audit Log` tab: kisne kya badla (app khud banata hai).
- Dates text mein `dd/mm/yyyy` rakho.

## Setup (ek baar)
1. **Google Cloud Console** -> naya project -> *APIs & Services* -> **Google Sheets API** -> Enable.
2. *IAM & Admin* -> *Service Accounts* -> Create -> us account ke *Keys* -> Add key -> JSON. File download hogi.
3. JSON mein `client_email` hota hai (xxx@xxx.iam.gserviceaccount.com). Apni Google Sheet kholo -> **Share** ->
   yeh email **Editor** access ke saath add karo. General access **Restricted** rakho (link wale sabko access mat do, Sheet mein passwords hain).
4. Sheet ka ID: URL mein `/d/<YE-WALA-HISSA>/edit`.

## Localhost
    npm install
    copy .env.example .env       # phir .env mein GOOGLE_SHEET_ID, SESSION_SECRET aur GOOGLE_SERVICE_ACCOUNT_FILE bharo
    npm start                    # http://localhost:3000

## Vercel
1. Repo **Private** rakho. `data/crm.xlsx` aur `node_modules` git se hata do (`git rm -r --cached data node_modules`).
2. Vercel -> Import repo (Framework: Other) -> Environment Variables:
   - `SESSION_SECRET` = lambi random string
   - `GOOGLE_SHEET_ID` = Sheet ka ID
   - `GOOGLE_SERVICE_ACCOUNT` = JSON key ka poora content (ek line)
   - purane `GITHUB_TOKEN` / `GITHUB_REPO` / `GITHUB_BRANCH` delete kar do
3. Deploy. Login Sheet ke `Login Creds` se hota hai.

## Notes
- Ageing = Plan Expiry Date - aaj ki date (din). Live calculate hota hai.
- Project Stage: Live = green, Pipeline (Feasibility / New / Configuration & Installation) = blue, Closure = red.
- Naya project: Sheet mein naya tab banao (header ke saath) ya app ke Upload Excel se file daalo -> naya project aur uski sites apne aap dikhengi.
- Payments tab: Active connections (closure ke bina) jinka Ageing 1 / 3 / 5 hai. Har row par "Renew" button.
- Site kholo -> "Change stage", "Renew / new payment", "Edit dates & status" (Admin ya edit-right wale users ke liye).
- Sheet mein haath se edit karoge to app mein 30 second tak mein dikhega.
- Vercel pe Upload Excel ki file ~4.5 MB se choti honi chahiye; badi file seedha Sheet mein import karo.
