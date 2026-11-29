# ISP CRM — HTML + CSS + JS (Node) | Excel = database

## Localhost
    npm install
    npm start            # http://localhost:3000
Login: `data/crm.xlsx` ki "Login Creds" sheet (email, Password), max 10 users (pehli 10 rows).
Local mode me upload seedha `data/crm.xlsx` me append hota hai.

## Vercel (Hobby) via GitHub
1. Folder GitHub pe push karo (data/crm.xlsx ke saath). Repo PRIVATE rakho (Excel me passwords hain).
2. Vercel -> Import repo (Framework: Other). Environment variables:
   - SESSION_SECRET = lambi random string
   - GITHUB_TOKEN   = fine-grained PAT, sirf is repo pe, Contents: Read & Write
   - GITHUB_REPO    = username/repo
   - GITHUB_BRANCH  = main
3. Deploy. Upload par Excel GitHub me commit hoti hai, data turant reflect hota hai.

## Structure
    public/index.html, style.css, app.js   -> frontend (vanilla)
    api/index.js                           -> backend (Vercel serverless function)
    server.js                              -> localhost server
    data/crm.xlsx                          -> database (TATA, Sapphire, Login Creds)

## Notes
- Ageing = Plan Expiry Date - aaj ki date (din). Live calculate hota hai, isliye kabhi purana nahi hota.
  (Excel ke andar chahiye to naye column me: `=IFERROR(DATE(RIGHT(H2,4),MID(H2,4,2),LEFT(H2,2))-TODAY(),"")`)
- Project Stage: Live = green, Pipeline (Feasibility/New/Installation) = blue, Closure = red (side panel me alag).
- Excel ka har tab = ek project. Naya tab add karo (Excel me ya Upload se) -> naya project + uski sites apne aap dikhengi.
- Payments tab: Active connections (closure ke bina) jinka Ageing 1 / 3 / 5 hai.
