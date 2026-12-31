// The page that says who we text and how people agree to it
// (withers-ventures-home #986, app/texts/route.ts). US carriers read it before
// they let our Quo number send texts, and our texts and forms can link to it.
// Styled like the privacy page (privacyPage.ts). The owner approved the
// wording on 2026-12-31; it makes promises to the people we text, so do not
// reword it without them.

export const TEXTS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Texts from Ben &amp; Jerry's Philadelphia</title>
<style>
  body { margin: 0; padding: 48px 20px; background: #0f172a; color: #e2e8f0;
         font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 34rem; margin: 0 auto; }
  h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
  p { margin: 0 0 1rem; color: #94a3b8; }
  b { color: #e2e8f0; }
  a { color: #e2e8f0; }
  blockquote { margin: 0 0 1rem; padding: 0.75rem 1rem; border-left: 3px solid #475569;
               background: #1e293b; color: #cbd5e1; }
</style>
</head>
<body>
<main>
<h1>Texts from Ben &amp; Jerry's Philadelphia</h1>
<p>We are Withers Ventures LLC, the owner of the Ben &amp; Jerry's scoop shop at 218 S 40th St, Philadelphia, PA 19104. We sell ice cream in the shop and cater events around Philadelphia.</p>
<p><b>Who we text:</b> catering customers, about an event they asked us about or booked, and our own staff, about their shifts. We don't send ads by text.</p>
<p><b>Customers:</b> you agree when you text us first, or when you give us your number for a catering event and tell us we can text you. What you agree to:</p>
<blockquote>By giving us your phone number, you agree to get texts from Ben &amp; Jerry's Philadelphia (Withers Ventures LLC) about your catering event. How many depends on your event. Message and data rates may apply. Reply STOP to stop. You don't have to agree to texts to buy from us.</blockquote>
<p><b>Staff:</b> you agree when you save your number in our staff app. What you agree to:</p>
<blockquote>By saving your number, you agree to get texts from Ben &amp; Jerry's Philadelphia (Withers Ventures LLC) about your shifts. How many depends on your schedule. Message and data rates may apply. Reply STOP to stop.</blockquote>
<p><b>To stop:</b> reply STOP to any text. Reply START to get them again.</p>
<p><b>Your number:</b> we don't sell it, and we don't share it, or the fact that you agreed to texts, with anyone for their marketing. More in our <a href="/privacy">privacy page</a>.</p>
<p><b>Questions:</b> call or text <a href="tel:+14452855019">(445) 285-5019</a> or write to <a href="mailto:catering@benjerryphilly.com">catering@benjerryphilly.com</a>.</p>
</main>
</body>
</html>
`;
