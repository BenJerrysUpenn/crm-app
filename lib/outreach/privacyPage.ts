// The privacy page linked from the footer of the cold outreach emails
// (app/privacy/route.ts). The owner approved this copy word for word on
// 2026-12-28, and its lines about texts (#986) on 2026-12-31; it makes promises
// to the people we email and text, so do not reword it without them. Styled
// like the unsubscribe page (unsubscribePage.ts).

export const PRIVACY_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Privacy</title>
<style>
  body { margin: 0; padding: 48px 20px; background: #0f172a; color: #e2e8f0;
         font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 34rem; margin: 0 auto; }
  h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
  p { margin: 0 0 1rem; color: #94a3b8; }
  b { color: #e2e8f0; }
  a { color: #e2e8f0; }
</style>
</head>
<body>
<main>
<h1>Privacy</h1>
<p>We are Withers Ventures LLC, the owner of the Ben &amp; Jerry's at 218 S 40th St, Philadelphia, PA 19104. This page covers our catering emails and our texts.</p>
<p><b>What we keep:</b> your name, email address, phone number, workplace and job title, and any events you've asked us about or booked.</p>
<p><b>Where we got it:</b> from you, from a wedding expo you signed up at, from a public website, or from Apollo, a business contact service.</p>
<p><b>What we use it for:</b> to email or call you about catering, answer you and run your event. We can see if you open an email or click a link in it.</p>
<p><b>Who else sees it:</b> the companies that run our email, records and payments, only to do that work. We don't sell your information.</p>
<p><b>Texts:</b> we text customers about their catering event and staff about their shifts, only if they agreed to it. We don't share your phone number, or the fact that you agreed to texts, with anyone for their marketing. Reply STOP to stop. More on <a href="/texts">our texts page</a>.</p>
<p><b>To stop our emails:</b> click Unsubscribe in any of them, or reply "no thanks." To see, correct or delete what we have about you, write to <a href="mailto:catering@benjerryphilly.com">catering@benjerryphilly.com</a>.</p>
</main>
</body>
</html>
`;
