require("dotenv").config();
const express = require("express");
const session = require("express-session");
const passport = require("passport");
const DiscordStrategy = require("passport-discord").Strategy;
const path = require("path");
const { createClient } = require("@libsql/client");

const app = express();

// --- SESIÓN ---
app.use(session({
  secret: "vantor-super-secret-key",
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false }
}));

// --- PASSPORT ---
const CLIENT_ID = process.env.CLIENT_ID || "1578738688723128401";
const CLIENT_SECRET = process.env.CLIENT_SECRET || "sJ7CxJaS7U_nYLN0NKftWePjmgCFDbc_";
const CALLBACK_URL = process.env.CALLBACK_URL || "https://vantor-gg.onrender.com/auth/callback";

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

passport.use(new DiscordStrategy({
    clientID: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    callbackURL: CALLBACK_URL,
    scope: ["identify", "guilds"]
  },
  (accessToken, refreshToken, profile, cb) => cb(null, profile)
));

app.use(passport.initialize());
app.use(passport.session());

// --- TURSO (Base de Datos) ---
const trackerDb = createClient({ 
    url: process.env.TURSO_URL, 
    authToken: process.env.TURSO_TOKEN 
});

// --- RASTREO DE USUARIOS ---
app.use(async (req, res, next) => {
  if (req.user) {
    try {
      await trackerDb.execute({
        sql: `INSERT INTO active_sessions (user_id, username, avatar, last_seen) VALUES (?, ?, ?, ?) 
              ON CONFLICT(user_id) DO UPDATE SET last_seen = ?, username = ?, avatar = ?`,
        args: [req.user.id, req.user.username, req.user.avatar, Date.now(), Date.now(), req.user.username, req.user.avatar]
      });
    } catch(e) {}
  }
  next();
});

// RUTA PÚBLICA PARA EL RADAR
app.get('/api/check-maintenance', async (req, res) => {
  try {
    const result = await trackerDb.execute(`SELECT maintenance_mode, maintenance_end FROM web_settings WHERE id = 1`);
    const isMaint = result.rows.length > 0 && result.rows[0].maintenance_mode === 1;
    res.json({ 
        maintenance: isMaint, 
        end_time: isMaint ? result.rows[0].maintenance_end : null 
    });
  } catch (e) {
    res.json({ maintenance: false, end_time: null });
  }
});
  } catch (e) {
    res.json({ maintenance: false });
  }
});

// --- MIDDLEWARE DE MANTENIMIENTO ---
app.use(async (req, res, next) => {
  // Dejamos pasar las rutas de admin, auth, mantenimiento y estáticos
  if (req.path.startsWith('/dashboard/admin') || req.path.startsWith('/auth') || req.path === '/maintenance' || req.path.includes('.')) {
    return next();
  }
  // Si es admin, puede pasar
  if (req.session && req.session.isAdmin) {
    return next();
  }

  try {
    const result = await trackerDb.execute(`SELECT maintenance_mode FROM web_settings WHERE id = 1`);
    if (result.rows.length > 0 && result.rows[0].maintenance_mode === 1) {
      return res.redirect('/maintenance');
    }
  } catch (e) {}
  
  next();
});

// --- RUTAS ---
app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.render("index", { botName: "Vantor | Official Bot", user: req.user });
});

app.get("/docs", (req, res) => res.render("docs", { botName: "Vantor", user: req.user }));
app.get("/terms", (req, res) => res.render("terms", { botName: "Vantor", user: req.user }));
app.get("/privacy", (req, res) => res.render("privacy", { botName: "Vantor", user: req.user }));
app.get("/cookies", (req, res) => res.render("cookies", { botName: "Vantor", user: req.user }));
app.get("/commands", (req, res) => res.render("commands", { botName: "Vantor", user: req.user }));
app.get("/changelog", (req, res) => res.render("changelog", { botName: "Vantor", user: req.user }));
app.get("/status", (req, res) => res.render("status", { botName: "Vantor", user: req.user }));
app.get("/getting-started", (req, res) => res.render("getting-started", { botName: "Vantor", user: req.user }));

app.get("/maintenance", (req, res) => {
  res.render("maintenance", { botName: "Vantor | Official Bot", user: req.user });
});

app.get("/dashboard", (req, res) => {
  if (!req.user) return res.redirect("/auth/discord");
  const adminGuilds = req.user.guilds.filter(g => (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20);
  res.render("profile", { user: req.user, guilds: adminGuilds });
});

app.get("/auth/discord", passport.authenticate("discord"));
app.get("/auth/callback",
  passport.authenticate("discord", { failureRedirect: "/" }),
  (req, res) => { res.redirect("/"); }
);
app.get("/logout", (req, res) => {
  req.logout(() => { res.redirect("/"); });
});

// --- DASHBOARD EXTRA ---
const dashboardExtraRoutes = require('./routes/dashboard-extra');
app.use('/dashboard', dashboardExtraRoutes);
console.log('[Vantor] Mounted /dashboard routes');

// --- START ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`[Vantor] Live on port ${PORT}`);
});


