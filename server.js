const express = require("express");
const session = require("express-session");
const passport = require("passport");
const DiscordStrategy = require("passport-discord").Strategy;
const path = require("path");
const { createClient } = require("@libsql/client");

const app = express();

// --- CONFIGURACIÓN DE LA SESIÓN ---
app.use(session({
  secret: "vantor-super-secret-key",
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false }
}));

// --- CONFIGURACIÓN DE PASSPORT ---
const CLIENT_ID = "1578738688723128401";
const CLIENT_SECRET = "sJ7CxJaS7U_nYLN0NKftWePjmgCFDbc_";
const CALLBACK_URL = "https://vantor-gg.onrender.com/auth/callback";

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

passport.use(new DiscordStrategy({
    clientID: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    callbackURL: CALLBACK_URL,
    scope: ["identify", "guilds"]
  },
  (accessToken, refreshToken, profile, cb) => {
    return cb(null, profile);
  }
));

app.use(passport.initialize());
app.use(passport.session());

// ==========================================
// CONEXIÓN A TURSO (Rastreo de usuarios)
// ==========================================
const trackerDb = createClient({ 
    url: process.env.TURSO_URL, 
    authToken: process.env.TURSO_TOKEN 
});

// ==========================================
// RASTREO DE USUARIOS EN LÍNEA (Global)
// ==========================================
app.use(async (req, res, next) => {
  if (req.user) {
    try {
      await trackerDb.execute({
        sql: `INSERT INTO active_sessions (user_id, username, avatar, last_seen) VALUES (?, ?, ?, ?) 
              ON CONFLICT(user_id) DO UPDATE SET last_seen = ?, username = ?, avatar = ?`,
        args: [req.user.id, req.user.username, req.user.avatar, Date.now(), Date.now(), req.user.username, req.user.avatar]
      });
    } catch(e) {
      // Error silencioso si la tabla no existe o falla la conexión
    }
  }
  next();
});
// ==========================================


// ==========================================
// MIDDLEWARE DE MANTENIMIENTO GLOBAL
// ==========================================
app.use(async (req, res, next) => {
  if (req.path.startsWith('/dashboard/admin') || req.path === '/maintenance' || req.path.startsWith('/auth') || req.path === '/favicon.ico') {
    return next();
  }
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

app.get('/maintenance', (req, res) => {
  res.render('maintenance', { botName: "Vantor | Official Bot", user: req.user });
});
// ==========================================

// --- RUTAS ---
app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));

// 1. Ruta principal (Landing Page)
app.get("/", (req, res) => {
  res.render("index", { botName: "Vantor | Official Bot", user: req.user });
});

// 2. Documentación
app.get("/docs", (req, res) => {
  res.render("docs", { botName: "Vantor | Official Bot", user: req.user });
});

// 3. Rutas Legales
app.get("/terms", (req, res) => res.render("terms", { botName: "Vantor | Official Bot", user: req.user }));
app.get("/privacy", (req, res) => res.render("privacy", { botName: "Vantor | Official Bot", user: req.user }));
app.get("/cookies", (req, res) => res.render("cookies", { botName: "Vantor | Official Bot", user: req.user }));

// Nuevas páginas de contenido
app.get("/commands", (req, res) => res.render("commands", { botName: "Vantor | Official Bot", user: req.user }));
app.get("/changelog", (req, res) => res.render("changelog", { botName: "Vantor | Official Bot", user: req.user }));
app.get("/status", (req, res) => res.render("status", { botName: "Vantor | Official Bot", user: req.user }));
app.get("/getting-started", (req, res) => res.render("getting-started", { botName: "Vantor | Official Bot", user: req.user }));
// 4. Dashboard (Protegida)
app.get("/dashboard", (req, res) => {
  if (!req.user) return res.redirect("/auth/discord");
  const adminGuilds = req.user.guilds.filter(g => (g.permissions & 0x8) === 0x8 || (g.permissions & 0x20) === 0x20);
  res.render("profile", { user: req.user, guilds: adminGuilds });
});

// 5. Rutas OAuth2
app.get("/auth/discord", passport.authenticate("discord"));
app.get("/auth/callback",
  passport.authenticate("discord", { failureRedirect: "/" }),
  (req, res) => { res.redirect("/"); }
);
app.get("/logout", (req, res) => {
  req.logout(() => { res.redirect("/"); });
});

// --- DASHBOARD EXTRA ROUTES ---
const dashboardExtraRoutes = require('./routes/dashboard-extra');
app.use('/dashboard', dashboardExtraRoutes);
console.log('[Vantor] Mounted /dashboard extra routes');

// --- INICIO DEL SERVIDOR ---
const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`=========================================`);
  console.log(`✅ Dashboard Web con Login de Discord.`);
  console.log(`🌐 Abre tu navegador en: http://localhost:${PORT}`);
  console.log(`=========================================`);
});



