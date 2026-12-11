const express = require('express');
const router = express.Router();
const { createClient } = require('@libsql/client');
const axios = require('axios');
require('dotenv').config();

const db = createClient({ url: process.env.TURSO_URL, authToken: process.env.TURSO_TOKEN });
router.use(express.urlencoded({ extended: true }));
router.use(express.json());

async function getDiscordData(guildId) {
  try {
    const [channelsRes, rolesRes] = await Promise.all([
      axios.get(`https://discord.com/api/v10/guilds/${guildId}/channels`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` } }),
      axios.get(`https://discord.com/api/v10/guilds/${guildId}/roles`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` } })
    ]);
    const textChannels = channelsRes.data.filter(c => c.type === 0);
    const categories = channelsRes.data.filter(c => c.type === 4);
    const roles = rolesRes.data.filter(r => r.name !== '@everyone' && !r.managed);
    return { textChannels, categories, roles };
  } catch (e) { return { textChannels: [], categories: [], roles: [] }; }
}

function isAdmin(req) { return req.session.isAdmin; }
function getUserGuild(req) {
  const guildId = req.query.guild || req.body.guild;
  if (!guildId || !req.user || !req.user.guilds) return null;
  const g = req.user.guilds.find(x => x.id === guildId);
  if (!g) return null;
  const isAdminPerm = (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20;
  return isAdminPerm ? g : null;
}

// ==========================================
// API DEL DASHBOARD (Stats y Users)
// ==========================================
router.get('/api/stats', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'No auth' });
  const guild = getUserGuild(req); if (!guild) return res.status(403).json({ error: 'No access' });
  let stats = { memberCount: 0, messageCount: 0, autoResponders: 0 };
  try {
    if (process.env.BOT_TOKEN) {
      const d = await axios.get(`https://discord.com/api/v10/guilds/${guild.id}?with_counts=true`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` } });
      stats.memberCount = d.data.approximate_member_count || 0;
    }
    const s = await db.execute({ sql: `SELECT messages_count FROM server_stats WHERE guild_id = ?`, args: [guild.id] });
    if (s.rows.length > 0) stats.messageCount = s.rows[0].messages_count;
    const a = await db.execute({ sql: `SELECT COUNT(*) as c FROM autoresponders WHERE guild_id = ?`, args: [guild.id] });
    stats.autoResponders = a.rows[0]?.c || 0;
    res.json(stats);
  } catch (err) { res.status(500).json({ error: 'DB error' }); }
});

// ==========================================
// API DEL ADMIN PANEL
// ==========================================
router.get('/admin/api/stats', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  let data = { totalGuilds: 0, totalMessages: 0, totalAR: 0, totalTickets: 0, activeUsers: [], system: { memory: (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2) + ' MB', uptime: (process.uptime() / 3600).toFixed(2) + ' hrs', nodeVersion: process.version } };
  try {
    const g = await db.execute(`SELECT COUNT(DISTINCT guild_id) as c FROM server_stats`); data.totalGuilds = g.rows[0]?.c || 0;
    const m = await db.execute(`SELECT SUM(messages_count) as c FROM server_stats`); data.totalMessages = m.rows[0]?.c || 0;
    const a = await db.execute(`SELECT COUNT(*) as c FROM autoresponders`); data.totalAR = a.rows[0]?.c || 0;
    const t = await db.execute(`SELECT COUNT(*) as c FROM tickets WHERE status = 'open'`); data.totalTickets = t.rows[0]?.c || 0;
    const fiveMinsAgo = Date.now() - (5 * 60 * 1000);
    const users = await db.execute({ sql: `SELECT * FROM active_sessions WHERE last_seen > ?`, args: [fiveMinsAgo] });
    data.activeUsers = users.rows.map(u => ({ name: u.username, avatar: u.avatar, id: u.user_id, status: 'Online' }));
    if (data.activeUsers.length === 0 && req.user) data.activeUsers.push({ name: req.user.username, avatar: req.user.avatar, id: req.user.id, status: 'Online' });
  } catch (e) { console.error(e); }
  res.json(data);
});

router.get('/admin/api/users', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  try { const users = await db.execute(`SELECT * FROM active_sessions ORDER BY last_seen DESC`); res.json(users.rows); } catch (e) { res.status(500).json({ error: 'DB error' }); }
});

router.get('/admin/api/directory', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  try {
    const usersDb = await db.execute(`SELECT * FROM active_sessions ORDER BY last_seen DESC`);
    const discordGuilds = await axios.get('https://discord.com/api/v10/users/@me/guilds', { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` } });
    const directory = usersDb.rows.map(user => ({ id: user.user_id, username: user.username, avatar: user.avatar, last_seen: user.last_seen, mutual_servers: discordGuilds.data.length }));
    res.json(directory);
  } catch (e) { res.status(500).json({ error: 'Error DB' }); }
});

// ==========================================
// MANTENIMIENTO (CON HORA DE FIN)
// ==========================================
router.get('/admin/api/maintenance', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  try {
    const s = await db.execute(`SELECT maintenance_mode, maintenance_end FROM web_settings WHERE id = 1`);
    res.json({ 
        maintenance: s.rows.length > 0 && s.rows[0].maintenance_mode === 1,
        end_time: s.rows.length > 0 ? s.rows[0].maintenance_end : null 
    });
  } catch (e) { res.status(500).json({ error: 'DB error' }); }
});

router.post('/admin/maintenance', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  try {
    const isActive = req.body.active ? 1 : 0;
    // Si se activa, el fin será dentro de 2 horas
    const endTime = isActive ? Date.now() + (2 * 60 * 60 * 1000) : null;
    
    await db.execute({
      sql: `INSERT INTO web_settings (id, maintenance_mode, maintenance_end) VALUES (1, ?, ?) 
            ON CONFLICT(id) DO UPDATE SET maintenance_mode = ?, maintenance_end = ?`,
      args: [isActive, endTime, isActive, endTime]
    });
    res.json({ success: true });
  } catch (e) { 
    console.error("Error setting maintenance:", e);
    res.status(500).json({ error: 'DB error' }); 
  }
});

// ==========================================
// LOGIN Y RENDER DEL PANEL
// ==========================================
router.get('/admin', (req, res) => {
  if (req.session.isAdmin) return res.redirect('/dashboard/admin/panel');
  res.render('admin-login', { error: req.query.error || null });
});

router.post('/admin/login', (req, res) => {
  if (req.body.password === "vantoradminpaneloficial@#@#1609") {
    req.session.isAdmin = true;
    res.redirect('/dashboard/admin/panel');
  } else {
    res.redirect('/dashboard/admin?error=Incorrect password');
  }
});

router.get('/admin/panel', (req, res) => {
  if (!req.session.isAdmin) return res.redirect('/dashboard/admin');
  res.render('admin-panel');
});

router.get('/admin/logout', (req, res) => {
  req.session.isAdmin = false;
  res.redirect('/dashboard');
});

// ==========================================
// BAN / UNBAN / RESTART
// ==========================================
router.post('/admin/restart', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  try { await db.execute({ sql: `INSERT INTO bot_commands (command, status, created_at) VALUES ('restart', 'pending', ?)`, args: [Date.now()] }); res.json({ success: true }); } catch (e) { res.status(500).json({ error: 'Error DB' }); }
});

router.post('/admin/ban', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  const { guild_id, user_id } = req.body;
  try { await db.execute({ sql: `INSERT INTO mod_actions (guild_id, user_id, action, reason, status, created_at) VALUES (?, ?, 'ban', 'Admin Panel', 'pending', ?)`, args: [guild_id, user_id, Date.now()] }); res.json({ success: true }); } catch (e) { res.status(500).json({ error: 'Error DB' }); }
});

router.post('/admin/unban', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No auth' });
  const { guild_id, user_id } = req.body;
  try { await db.execute({ sql: `INSERT INTO mod_actions (guild_id, user_id, action, reason, status, created_at) VALUES (?, ?, 'unban', 'Admin Panel', 'pending', ?)`, args: [guild_id, user_id, Date.now()] }); res.json({ success: true }); } catch (e) { res.status(500).json({ error: 'Error DB' }); }
});


// ==========================================
// RUTA DE CONFIGURACIÓN (Settings)
// ==========================================
router.get('/settings', async (req, res) => {
  if (!req.user) return res.redirect('/auth/discord');
  const guildId = req.query.guild;
  if (!guildId) return res.redirect('/dashboard');

  const adminGuilds = req.user.guilds.filter(g => (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20);
  const guild = adminGuilds.find(g => g.id === guildId);
  if (!guild) return res.redirect('/dashboard');

  const tab = req.query.tab || 'autoresponders';
  let errorMsg = req.query.error || null, successMsg = req.query.success || null;
  
  let autoresponders = [], ticketConfig = null, welcomeConfig = null, logsConfig = null, modConfig = null, goodbyeConfig = null;
  const { textChannels, categories, roles } = await getDiscordData(guild.id);

  try {
    const a = await db.execute({ sql: `SELECT * FROM autoresponders WHERE guild_id = ?`, args: [guild.id] });
    autoresponders = a.rows;
    const tc = await db.execute({ sql: `SELECT * FROM ticket_config WHERE guild_id = ?`, args: [guild.id] });
    if (tc.rows.length > 0) ticketConfig = tc.rows[0];
    const wc = await db.execute({ sql: `SELECT * FROM welcome_config WHERE guild_id = ?`, args: [guild.id] });
    if (wc.rows.length > 0) welcomeConfig = wc.rows[0];
    const lc = await db.execute({ sql: `SELECT * FROM logs_config WHERE guild_id = ?`, args: [guild.id] });
    if (lc.rows.length > 0) logsConfig = lc.rows[0];
    const mc = await db.execute({ sql: `SELECT * FROM mod_config WHERE guild_id = ?`, args: [guild.id] });
    if (mc.rows.length > 0) modConfig = mc.rows[0];
    const gc = await db.execute({ sql: `SELECT * FROM goodbye_config WHERE guild_id = ?`, args: [guild.id] });
    if (gc.rows.length > 0) goodbyeConfig = gc.rows[0];
  } catch (err) { console.error(err); }

  res.render('dashboard-settings', { 
      user: req.user, 
      guild, 
      guilds: adminGuilds, 
      autoresponders, 
      ticketConfig, 
      welcomeConfig, 
      logsConfig, 
      modConfig, 
      goodbyeConfig, 
      textChannels, 
      categories, 
      roles, 
      currentTab: tab, 
      errorMsg, 
      successMsg 
  });
});

module.exports = router;

