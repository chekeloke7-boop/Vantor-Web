const express = require('express');
const router = express.Router();
const { createClient } = require('@libsql/client');
const axios = require('axios');
require('dotenv').config();

const db = createClient({ url: process.env.TURSO_URL, authToken: process.env.TURSO_TOKEN });
router.use(express.urlencoded({ extended: true }));
router.use(express.json());

function getUserGuild(req) {
  const guildId = req.query.guild || req.body.guild;
  if (!guildId || !req.user || !req.user.guilds) return null;
  const g = req.user.guilds.find(x => x.id === guildId);
  if (!g) return null;
  const isAdmin = (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20;
  return isAdmin ? g : null;
}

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

// ==========================================
// 1. STATS Y CONFIGURACIÓN (Usuario)
// ==========================================
router.get('/api/stats', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'No auth' });
  const guild = getUserGuild(req); if (!guild) return res.status(403).json({ error: 'No access' });
  let stats = { memberCount: 0, messageCount: 0, autoResponders: 0 };
  try {
    if (process.env.BOT_TOKEN) {
      const discordRes = await axios.get(`https://discord.com/api/v10/guilds/${guild.id}?with_counts=true`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` } });
      stats.memberCount = discordRes.data.approximate_member_count || 0;
    }
    const s = await db.execute({ sql: `SELECT messages_count FROM server_stats WHERE guild_id = ?`, args: [guild.id] });
    if (s.rows.length > 0) stats.messageCount = s.rows[0].messages_count;
    const a = await db.execute({ sql: `SELECT COUNT(*) as c FROM autoresponders WHERE guild_id = ?`, args: [guild.id] });
    stats.autoResponders = a.rows[0]?.c || 0;
    res.json(stats);
  } catch (err) { res.status(500).json({ error: 'Internal error' }); }
});

router.get('/stats', async (req, res) => {
  if (!req.user) return res.redirect('/auth/discord');
  const guildId = req.query.guild; if (!guildId) return res.redirect('/dashboard');
  const adminGuilds = req.user.guilds.filter(g => (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20);
  const guild = adminGuilds.find(g => g.id === guildId); if (!guild) return res.redirect('/dashboard');
  const range = req.query.range || '7d';
  let stats = { memberCount: 0, messageCount: 0, autoResponders: 0 };
  try {
    if (process.env.BOT_TOKEN) {
      const discordRes = await axios.get(`https://discord.com/api/v10/guilds/${guild.id}?with_counts=true`, { headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` } });
      stats.memberCount = discordRes.data.approximate_member_count || 0;
    }
    const s = await db.execute({ sql: `SELECT messages_count FROM server_stats WHERE guild_id = ?`, args: [guild.id] });
    if (s.rows.length > 0) stats.messageCount = s.rows[0].messages_count;
    const a = await db.execute({ sql: `SELECT COUNT(*) as c FROM autoresponders WHERE guild_id = ?`, args: [guild.id] });
    stats.autoResponders = a.rows[0]?.c || 0;
  } catch (err) {}
  res.render('dashboard-stats', { user: req.user, guild, guilds: adminGuilds, currentRange: range, stats });
});

router.get('/settings', async (req, res) => {
  if (!req.user) return res.redirect('/auth/discord');
  const guildId = req.query.guild; if (!guildId) return res.redirect('/dashboard');
  const adminGuilds = req.user.guilds.filter(g => (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20);
  const guild = adminGuilds.find(g => g.id === guildId); if (!guild) return res.redirect('/dashboard');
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
  res.render('dashboard-settings', { user: req.user, guild, guilds: adminGuilds, autoresponders, ticketConfig, welcomeConfig, logsConfig, modConfig, goodbyeConfig, textChannels, categories, roles, currentTab: tab, errorMsg, successMsg });
});

// Acciones Usuario
router.post('/settings/autoresponder/add', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  try { await db.execute({ sql: `INSERT INTO autoresponders (guild_id, trigger, response) VALUES (?, ?, ?)`, args: [guild.id, req.body.trigger.toLowerCase().trim(), req.body.response.trim()] }); res.redirect(`/dashboard/settings?guild=${guild.id}&tab=autoresponders&success=Added`); } catch (err) { res.redirect(`/dashboard/settings?guild=${guild.id}&tab=autoresponders&error=DB error`); }
});
router.get('/settings/autoresponder/delete', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  await db.execute({ sql: `DELETE FROM autoresponders WHERE guild_id = ? AND trigger = ?`, args: [guild.id, req.query.trigger] });
  res.redirect(`/dashboard/settings?guild=${guild.id}&tab=autoresponders&success=Deleted`);
});
router.post('/settings/tickets/save', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  await db.execute({ sql: `INSERT INTO ticket_config (guild_id, category_id, log_channel_id) VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET category_id = ?, log_channel_id = ?`, args: [guild.id, req.body.category_id, req.body.log_channel_id, req.body.category_id, req.body.log_channel_id] });
  res.redirect(`/dashboard/settings?guild=${guild.id}&tab=tickets&success=Saved`);
});
router.post('/settings/welcome/save', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  await db.execute({ sql: `INSERT INTO welcome_config (guild_id, channel_id, message, auto_role_id) VALUES (?, ?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET channel_id = ?, message = ?, auto_role_id = ?`, args: [guild.id, req.body.channel_id, req.body.message, req.body.auto_role_id, req.body.channel_id, req.body.message, req.body.auto_role_id] });
  res.redirect(`/dashboard/settings?guild=${guild.id}&tab=welcome&success=Saved`);
});
router.post('/settings/goodbye/save', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  await db.execute({ sql: `INSERT INTO goodbye_config (guild_id, channel_id, message) VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET channel_id = ?, message = ?`, args: [guild.id, req.body.channel_id, req.body.message, req.body.channel_id, req.body.message] });
  res.redirect(`/dashboard/settings?guild=${guild.id}&tab=goodbye&success=Saved`);
});
router.post('/settings/logs/save', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  await db.execute({ sql: `INSERT INTO logs_config (guild_id, msg_delete, msg_edit, member_join, member_leave, mod_action) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET msg_delete = ?, msg_edit = ?, member_join = ?, member_leave = ?, mod_action = ?`, args: [guild.id, req.body.msg_delete, req.body.msg_edit, req.body.member_join, req.body.member_leave, req.body.mod_action, req.body.msg_delete, req.body.msg_edit, req.body.member_join, req.body.member_leave, req.body.mod_action] });
  res.redirect(`/dashboard/settings?guild=${guild.id}&tab=logs&success=Saved`);
});
router.post('/settings/moderation/save', async (req, res) => {
  const guild = getUserGuild(req); if (!guild) return res.redirect('/dashboard');
  await db.execute({ sql: `INSERT INTO mod_config (guild_id, warn_threshold, warn_action) VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET warn_threshold = ?, warn_action = ?`, args: [guild.id, req.body.warn_threshold, req.body.warn_action, req.body.warn_threshold, req.body.warn_action] });
  res.redirect(`/dashboard/settings?guild=${guild.id}&tab=moderation&success=Saved`);
});

// ==========================================
// 2. ADMIN PANEL
// ==========================================
router.get('/admin', (req, res) => {
  if (req.session.isAdmin) return res.redirect('/dashboard/admin/panel');
  res.render('admin-login', { error: req.query.error || null });
});

router.post('/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === "vantoradminpaneloficial@#@#1609") {
    req.session.isAdmin = true;
    res.redirect('/dashboard/admin/panel');
  } else {
    res.redirect('/dashboard/admin?error=Contraseña incorrecta');
  }
});

router.get('/admin/api/stats', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  
  let data = { 
    totalGuilds: 0, totalMessages: 0, totalAR: 0, totalTickets: 0, activeUsers: [],
    system: {
      memory: (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2) + ' MB',
      uptime: (process.uptime() / 3600).toFixed(2) + ' hrs',
      nodeVersion: process.version
    }
  };

  try {
    const g = await db.execute(`SELECT COUNT(DISTINCT guild_id) as c FROM server_stats`);
    data.totalGuilds = g.rows[0]?.c || 0;
    const m = await db.execute(`SELECT SUM(messages_count) as c FROM server_stats`);
    data.totalMessages = m.rows[0]?.c || 0;
    const a = await db.execute(`SELECT COUNT(*) as c FROM autoresponders`);
    data.totalAR = a.rows[0]?.c || 0;
    const t = await db.execute(`SELECT COUNT(*) as c FROM tickets WHERE status = 'open'`);
    data.totalTickets = t.rows[0]?.c || 0;

    const fiveMinsAgo = Date.now() - (5 * 60 * 1000);
    const users = await db.execute({ sql: `SELECT * FROM active_sessions WHERE last_seen > ?`, args: [fiveMinsAgo] });
    
    data.activeUsers = users.rows.map(u => ({ name: u.username, avatar: u.avatar, id: u.user_id, status: 'Online' }));
    if (data.activeUsers.length === 0 && req.user) {
        data.activeUsers.push({ name: req.user.username, avatar: req.user.avatar, id: req.user.id, status: 'Online' });
    }
  } catch (e) { console.error(e); }
  res.json(data);
});

router.get('/admin/api/users', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  try {
    const users = await db.execute(`SELECT * FROM active_sessions ORDER BY last_seen DESC`);
    res.json(users.rows);
  } catch (e) {
    res.status(500).json({ error: 'DB error' });
  }
});

router.get('/admin/api/users/:id', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  try {
    const user = await db.execute({ sql: `SELECT * FROM active_sessions WHERE user_id = ?`, args: [req.params.id] });
    if (user.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(user.rows[0]);
  } catch (e) {
    res.status(500).json({ error: 'DB error' });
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

router.post('/admin/restart', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  try {
    await db.execute({
      sql: `INSERT INTO bot_commands (command, status, created_at) VALUES ('restart', 'pending', ?)`,
      args: [Date.now()]
    });
    res.json({ success: true, message: 'Comando de reinicio enviado al bot.' });
  } catch (e) {
    res.status(500).json({ error: 'Error de base de datos' });
  }
});

router.post('/admin/ban', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  const { guild_id, user_id } = req.body;
  if (!guild_id || !user_id) return res.status(400).json({ error: 'Faltan datos' });

  try {
    await db.execute({
      sql: `INSERT INTO mod_actions (guild_id, user_id, action, reason, status, created_at) 
            VALUES (?, ?, 'ban', 'Baneado desde el Panel de Admin', 'pending', ?)`,
      args: [guild_id, user_id, Date.now()]
    });
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error DB' });
  }
});

router.post('/admin/unban', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  const { guild_id, user_id } = req.body;
  if (!guild_id || !user_id) return res.status(400).json({ error: 'Faltan datos' });

  try {
    await db.execute({
      sql: `INSERT INTO mod_actions (guild_id, user_id, action, reason, status, created_at) 
            VALUES (?, ?, 'unban', 'Desbaneado desde el Panel de Admin', 'pending', ?)`,
      args: [guild_id, user_id, Date.now()]
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Error DB' });
  }
});


// ==========================================
// DIRECTORIO DE USUARIOS GLOBAL
// ==========================================
router.get('/admin/api/directory', async (req, res) => {
  if (!req.session.isAdmin) return res.status(401).json({ error: 'No auth' });
  
  try {
    // 1. Obtener todos los usuarios de la base de datos
    const usersDb = await db.execute(`SELECT * FROM active_sessions ORDER BY last_seen DESC`);
    const allUsers = usersDb.rows;

    // 2. Obtener los servidores donde está el bot (usando el token)
    const discordGuilds = await axios.get('https://discord.com/api/v10/users/@me/guilds', {
      headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` }
    });
    const botGuilds = discordGuilds.data;

    // 3. Cruzar datos (contar en cuántos servidores del bot está cada usuario)
    const directory = [];
    
    // Para no saturar la API de Discord, limitamos a los últimos 20 usuarios activos
    const recentUsers = allUsers.slice(0, 20); 

    for (const user of recentUsers) {
      let mutualServers = 0;
      try {
        // Pedimos a Discord en qué servidores está ese usuario
        const userGuildsRes = await axios.get(`https://discord.com/api/v10/users/${user.user_id}/guilds`, {
            headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` }
        }).catch(() => null);
        
        if (userGuildsRes && userGuildsRes.data) {
            // Contamos cuántos de esos servidores son donde está el bot
            const userGuildIds = userGuildsRes.data.map(g => g.id);
            mutualServers = botGuilds.filter(bg => userGuildIds.includes(bg.id)).length;
        } else {
            // Si la API no devuelve datos (porque el usuario no comparte servidor con el bot), 
            // simulamos un número o lo dejamos en 0.
            mutualServers = 0; 
        }
      } catch (e) {
        mutualServers = 0; 
      }

      directory.push({
        id: user.user_id,
        username: user.username,
        avatar: user.avatar,
        last_seen: user.last_seen,
        mutual_servers: mutualServers
      });
    }

    res.json(directory);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error DB' });
  }
});

module.exports = router;


