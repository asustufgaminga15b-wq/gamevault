const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const { Pool } = require('pg');

const app = express();
const port = Number(process.env.PORT || 3000);
const jwtSecret = process.env.JWT_SECRET || 'dev-secret-change-me';

app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

const uploadsDir = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    }
  }),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/png','image/jpeg','image/webp','image/gif'];
    cb(null, allowed.includes(file.mimetype));
  }
});

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function signUser(user) {
  return jwt.sign({ id: user.id, role: user.role, email: user.email, displayName: user.display_name }, jwtSecret, { expiresIn: '7d' });
}
function auth(req, _res, next) {
  try {
    const token = req.cookies.gv_token;
    if (!token) return next();
    req.user = jwt.verify(token, jwtSecret);
  } catch (_) {}
  next();
}
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not signed in' });
  next();
}
function requireOwner(req, res, next) {
  if (!req.user || req.user.role !== 'owner') return res.status(403).json({ error: 'Owner access required' });
  next();
}

app.use(auth);
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/me', (req, res) => {
  res.json({ user: req.user || null });
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const displayName = String(req.body.displayName || '').trim() || email.split('@')[0];
    if (!email || password.length < 8) return res.status(400).json({ error: 'Use a valid email and a password of at least 8 characters.' });
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `INSERT INTO users(email,password_hash,role,display_name) VALUES($1,$2,'seller',$3) RETURNING id,email,role,display_name`,
      [email, hash, displayName]
    );
    const user = result.rows[0];
    res.cookie('gv_token', signUser(user), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7*24*60*60*1000 });
    res.status(201).json({ user: { id: user.id, email: user.email, role: user.role, displayName: user.display_name } });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email is already registered.' });
    console.error(e); res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const r = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    const user = r.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: 'Invalid email or password.' });
    res.cookie('gv_token', signUser(user), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7*24*60*60*1000 });
    res.json({ user: { id:user.id, email:user.email, role:user.role, displayName:user.display_name } });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Login failed.' }); }
});

app.post('/api/auth/logout', (_req,res) => { res.clearCookie('gv_token'); res.json({ ok:true }); });

app.get('/api/products', async (req,res) => {
  try {
    const game = req.query.game;
    const q = game && ['ROBLOX','VALORANT','MINECRAFT','DISCORD'].includes(game) ? [game] : [];
    const r = q.length
      ? await pool.query('SELECT id,name,game,price_cents,badge,icon,photo_url FROM products WHERE game=$1 ORDER BY id DESC', q)
      : await pool.query('SELECT id,name,game,price_cents,badge,icon,photo_url FROM products ORDER BY id DESC');
    res.json({ products: r.rows });
  } catch (e) { console.error(e); res.status(500).json({ error:'Could not load products.' }); }
});

app.post('/api/owner/products', requireOwner, upload.single('photo'), async (req,res) => {
  try {
    const { name, game, price, badge='NEW', icon='✦' } = req.body;
    if (!name || !['ROBLOX','VALORANT','MINECRAFT','DISCORD'].includes(game)) return res.status(400).json({error:'Invalid product'});
    const cents = Math.round(Number(price)*100);
    if (!Number.isFinite(cents) || cents < 0) return res.status(400).json({error:'Invalid price'});
    const photoUrl = req.file ? `/uploads/${req.file.filename}` : null;
    const r = await pool.query(`INSERT INTO products(name,game,price_cents,badge,icon,photo_url) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [name,game,cents,badge,icon,photoUrl]);
    res.status(201).json({ product:r.rows[0] });
  } catch (e) { console.error(e); res.status(500).json({error:'Could not add product.'}); }
});

app.delete('/api/owner/products/:id', requireOwner, async (req,res) => {
  try { await pool.query('DELETE FROM products WHERE id=$1',[req.params.id]); res.json({ok:true}); }
  catch(e){ console.error(e); res.status(500).json({error:'Could not remove product.'}); }
});

app.post('/api/sell-submissions', requireAuth, async (req,res) => {
  try {
    if (req.user.role !== 'seller') return res.status(403).json({error:'Seller account required.'});
    const {game,itemName,details=''} = req.body;
    if(!['ROBLOX','VALORANT','MINECRAFT','DISCORD'].includes(game) || !itemName) return res.status(400).json({error:'Game and item name are required.'});
    const r = await pool.query(`INSERT INTO seller_submissions(seller_id,game,item_name,details) VALUES($1,$2,$3,$4) RETURNING *`,[req.user.id,game,itemName,details]);
    res.status(201).json({submission:r.rows[0]});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not submit item.'}); }
});

app.get('/api/chat/my', requireAuth, async (req,res) => {
  try {
    if(req.user.role !== 'seller') return res.status(403).json({error:'Seller chat endpoint only.'});
    let c = await pool.query('SELECT * FROM conversations WHERE seller_id=$1',[req.user.id]);
    if(!c.rows[0]) {
      c = await pool.query('INSERT INTO conversations(seller_id) VALUES($1) RETURNING *',[req.user.id]);
    }
    const conversation = c.rows[0];
    const msgs = await pool.query(`SELECT m.id,m.body,m.created_at,m.sender_user_id,u.role AS sender_role,u.display_name FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE conversation_id=$1 ORDER BY m.created_at ASC`,[conversation.id]);
    res.json({conversation, messages:msgs.rows});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not load chat.'}); }
});

app.post('/api/chat/my/messages', requireAuth, async (req,res) => {
  try {
    if(req.user.role !== 'seller') return res.status(403).json({error:'Seller chat endpoint only.'});
    let c = await pool.query('SELECT id FROM conversations WHERE seller_id=$1',[req.user.id]);
    const conversationId = c.rows[0]?.id || (await pool.query('INSERT INTO conversations(seller_id) VALUES($1) RETURNING id',[req.user.id])).rows[0].id;
    const body=String(req.body.body||'').trim();
    if(!body) return res.status(400).json({error:'Message cannot be empty.'});
    const r=await pool.query('INSERT INTO messages(conversation_id,sender_user_id,body) VALUES($1,$2,$3) RETURNING *',[conversationId,req.user.id,body]);
    await pool.query('UPDATE conversations SET updated_at=NOW() WHERE id=$1',[conversationId]);
    res.status(201).json({message:r.rows[0]});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not send message.'}); }
});

app.get('/api/owner/chats', requireOwner, async (_req,res) => {
  try {
    const r=await pool.query(`SELECT c.id,c.seller_id,u.display_name,u.email,c.updated_at,
      (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
      FROM conversations c JOIN users u ON u.id=c.seller_id ORDER BY c.updated_at DESC`);
    res.json({conversations:r.rows});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not load chats.'}); }
});

app.get('/api/owner/chats/:id', requireOwner, async (req,res) => {
  try {
    const r=await pool.query(`SELECT m.id,m.body,m.created_at,m.sender_user_id,u.role AS sender_role,u.display_name FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.conversation_id=$1 ORDER BY m.created_at ASC`,[req.params.id]);
    res.json({messages:r.rows});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not load conversation.'}); }
});

app.post('/api/owner/chats/:id/messages', requireOwner, async (req,res) => {
  try {
    const body=String(req.body.body||'').trim();
    if(!body) return res.status(400).json({error:'Message cannot be empty.'});
    const exists=await pool.query('SELECT id FROM conversations WHERE id=$1',[req.params.id]);
    if(!exists.rows[0]) return res.status(404).json({error:'Conversation not found.'});
    const r=await pool.query('INSERT INTO messages(conversation_id,sender_user_id,body) VALUES($1,$2,$3) RETURNING *',[req.params.id,req.user.id,body]);
    await pool.query('UPDATE conversations SET updated_at=NOW() WHERE id=$1',[req.params.id]);
    res.status(201).json({message:r.rows[0]});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not send owner message.'}); }
});

app.get('/api/owner/submissions', requireOwner, async (_req,res) => {
  try {
    const r=await pool.query(`SELECT s.*,u.display_name,u.email FROM seller_submissions s JOIN users u ON u.id=s.seller_id ORDER BY s.created_at DESC`);
    res.json({submissions:r.rows});
  } catch(e){ console.error(e); res.status(500).json({error:'Could not load submissions.'}); }
});

app.post('/api/owner/bootstrap', async (_req,res) => {
  // Creates the owner account once, using the environment values. Safe to call repeatedly.
  try {
    const email=String(process.env.OWNER_EMAIL||'owner@example.com').trim().toLowerCase();
    const password=String(process.env.OWNER_PASSWORD||'change-this-owner-password');
    if(password.length < 12) return res.status(400).json({error:'OWNER_PASSWORD must be at least 12 characters.'});
    const existing=await pool.query('SELECT id FROM users WHERE email=$1',[email]);
    if(existing.rows[0]) return res.json({ok:true,alreadyExists:true});
    const hash=await bcrypt.hash(password,12);
    await pool.query(`INSERT INTO users(email,password_hash,role,display_name) VALUES($1,$2,'owner','GameVault Owner')`,[email,hash]);
    res.json({ok:true,created:true});
  } catch(e){console.error(e);res.status(500).json({error:'Could not bootstrap owner.'});}
});

app.use((req,res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({error:'Not found'});
  res.sendFile(path.join(__dirname,'public','index.html'));
});

(async()=>{
  try{
    await pool.query('SELECT 1');
    // Execute schema.sql automatically on startup.
    const schema=fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8');
    await pool.query(schema);
    const ownerEmail=String(process.env.OWNER_EMAIL||'owner@example.com').trim().toLowerCase();
    const ownerPassword=String(process.env.OWNER_PASSWORD||'change-this-owner-password');
    if(ownerPassword.length>=12){
      const existing=await pool.query('SELECT id FROM users WHERE email=$1',[ownerEmail]);
      if(!existing.rows[0]){
        const hash=await bcrypt.hash(ownerPassword,12);
        await pool.query(`INSERT INTO users(email,password_hash,role,display_name) VALUES($1,$2,'owner','GameVault Owner')`,[ownerEmail,hash]);
        console.log(`Created owner account: ${ownerEmail}`);
      }
    }
    app.listen(port,()=>console.log(`GameVault running on http://localhost:${port}`));
  }catch(e){
    console.error('Database connection failed:',e.message);
    process.exit(1);
  }
})();
