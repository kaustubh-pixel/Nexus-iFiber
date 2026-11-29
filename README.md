# ISP CRM — HTML + CSS + JS (Node) | Excel = database

## Localhost
    npm install
    npm start            # http://localhost:3000
Login: `data/crm.xlsx` ki "Login Creds" sheet, max 10 users. Users ko ab app ke **Admin panel** se manage karo (Role / Projects / Permissions columns apne aap bhar jaate hain).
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
- Stage badlo: Site kholo -> "Change stage" -> koi bhi stage (Feasibility / New / Configuration & Installation / Live / Closure). Site ke saare connections ka stage badal jaata hai.
- Naya payment: connection par "Renew / new payment" -> Payment date, Plan start, Plan expiry (duration se auto) aur Status set karke Save. Payments tab ki har row par bhi "Renew" button hai. "Edit dates & status" se kuch bhi manually badal sakte ho (jaise plan Suspended).
- Admin panel (sirf admin): 10 users tak, har user ke liye project-wise access aur rights (Edit / Upload Excel / View ISP passwords). Admin ko sab kuch milta hai. Sheet mein Role column nahi hai to pehla user admin maana jaata hai.
- Har edit / user change "Audit Log" sheet mein (time, user, kya badla) likha jaata hai; Admin panel mein dikhta hai.
- Edits seedha `data/crm.xlsx` mein save hote hain (Vercel pe GitHub commit), isliye GITHUB_TOKEN wali setup zaroori hai.
