// Stores the email in a list hosted by the mail provider (a US company) and sends a welcome email.
export default async function handler(req, res) {
  const { email } = req.body;
  await fetch('https://api.mailprovider.example/v3/lists/waitlist/members', { method: 'POST', body: JSON.stringify({ email_address: email, status: 'subscribed' }) });
  res.redirect(303, '/thanks.html');
}
