export default async function handler(req, res) {
  const { name, email, password } = req.body;
  await db.users.insert({ name, email, password: await hash(password), createdAt: Date.now() });
  res.redirect(303, '/welcome');
}
