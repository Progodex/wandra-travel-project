'use strict';
const http   = require('http');
const fs     = require('fs');
const path   = require('path');
// TODO: MongoDB migration - connect mongoose here

// Use MongoDB database layer
const db = require('../db/mongo-database');

const PORT   = process.env.PORT || 3000;
const VIEWS  = path.join(__dirname, 'wandra', 'views');
const PUBLIC = path.join(__dirname, 'public');

// TODO: await mongoose.connect(process.env.MONGO_URI)
console.log('✦ Wandra — MongoDB ready (connect URI)');

// Clean expired sessions every hour
// setInterval(() => { const n = db.cleanExpiredSessions(); if(n>0) console.log(`Cleaned ${n} expired sessions`); }, 3600000);
setInterval(() => { const n = db.cleanExpiredSessions(); if(n>0) console.log(`Cleaned ${n} expired sessions`); }, 3600000);

const MIME = { '.html':'text/html;charset=utf-8','.css':'text/css','.js':'application/javascript','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2' };

// ── Helpers ─────────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve,reject) => {
    let data='';
    req.on('data',c=>{ data+=c; if(data.length>2e6) req.destroy(); });
    req.on('end',()=>{
      try {
        const ct=req.headers['content-type']||'';
        if(ct.includes('application/json')) resolve(JSON.parse(data||'{}'));
        else if(ct.includes('x-www-form-urlencoded')){const p={};new URLSearchParams(data).forEach((v,k)=>{p[k]=v;});resolve(p);}
        else resolve({});
      } catch { resolve({}); }
    });
    req.on('error',reject);
  });
}

function parseCookies(req) {
  const c={};
  (req.headers.cookie||'').split(';').forEach(p=>{const[k,...v]=p.split('=');if(k)c[k.trim()]=decodeURIComponent(v.join('=').trim());});
  return c;
}

function json(res,status,data) {
  const body=JSON.stringify(data);
  res.writeHead(status,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});
  res.end(body);
}

function redirect(res,loc,status=302) { res.writeHead(status,{'Location':loc}); res.end(); }

function serveFile(res,filePath,status=200) {
  if(!fs.existsSync(filePath)){res.writeHead(404);res.end('Not Found');return;}
  const ext=path.extname(filePath).toLowerCase();
  res.writeHead(status,{'Content-Type':MIME[ext]||'application/octet-stream'});
  res.end(fs.readFileSync(filePath));
}

function serveView(res,name,status=200) { serveFile(res,path.join(VIEWS,name+'.html'),status); }

function getCurrentUser(req) {
  const cookies=parseCookies(req);
  const token=cookies.session_id;
  if(!token) return null;
  const sess=db.getSession(token);
  if(!sess) return null;
  return db.getUserById(sess.user_id);
}

function safeUser(u) {
  if(!u) return null;
  const {password,verify_token,reset_token,...safe}=u;
  return safe;
}

function requireAdmin(user) { return user && user.role==='admin'; }

// ── Rate limit helper ───────────────────────────────────────────────────────
function rl(res, key, max=10, win=3600) {
  return db.checkRateLimit(key, max, win).then(r => {
    if (!r.allowed) {
      json(res,429,{ok:false,message:`Too many requests. Try again in ${Math.ceil(r.retryAfter/60)} min.`});
      return false;
    }
    return true;
  });
}

// ── ROUTER ──────────────────────────────────────────────────────────────────
const server = http.createServer(async (req,res) => {
  req.cookies = parseCookies(req);
  req.ip      = req.socket.remoteAddress||'127.0.0.1';

  const url    = new URL(req.url,`http://localhost:${PORT}`);
  const method = req.method.toUpperCase();
  let   route  = url.pathname.replace(/\/+$/,'') || '/';

  // ── Static ────────────────────────────────────────────────────────────────
  if (route.startsWith('/public/')) {
    return serveFile(res, path.join(PUBLIC, route.slice(7)));
  }

  const user = getCurrentUser(req);

  // ════════════════════════════════════════════
  // PAGE ROUTES
  // ════════════════════════════════════════════
  if (method === 'GET') {
    if (route==='/'||route==='/home')          return serveView(res,'home');
    if (route==='/login')    { if(user) return redirect(res,'/dashboard'); return serveView(res,'login'); }
    if (route==='/signup')   { if(user) return redirect(res,'/dashboard'); return serveView(res,'signup'); }
    if (route==='/dashboard'){ if(!user) return redirect(res,'/login?next=/dashboard'); return serveView(res,'dashboard'); }
    if (route==='/bookings') { if(!user) return redirect(res,'/login?next=/bookings'); return serveView(res,'bookings'); }
    if (route==='/admin')    { if(!requireAdmin(user)) return redirect(res,'/login'); return serveView(res,'admin/index'); }
    if (route==='/forgot-password')  return serveView(res,'forgot-password');
    if (route==='/reset-password')   return serveView(res,'reset-password');
    if (route==='/verify-email') {
      const token=url.searchParams.get('token');
      const ok=db.verifyEmail(token||'');
      return redirect(res, ok?'/login?verified=1':'/login?verifyFail=1');
    }
    if (route==='/404') return serveView(res,'404',404);
  }

  // ════════════════════════════════════════════
  // API ROUTES
  // ════════════════════════════════════════════
  if (route.startsWith('/api/')) {
    res.setHeader('Content-Type','application/json');
    res.setHeader('X-Content-Type-Options','nosniff');

    // ── Public auth ─────────────────────────
    if (route==='/api/auth/signup' && method==='POST') {
      // Remove rate limit for signup

      const body=await readBody(req);
      const {full_name,email,password,confirm_password,phone,country}=body;
      const errs={};
      if(!full_name||full_name.trim().length<2)   errs.full_name='Name must be at least 2 characters.';
      if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.email='Please enter a valid email.';
      if(!password||password.length<8)             errs.password='Password must be at least 8 characters.';
      else if(!/[A-Z]/.test(password))             errs.password='Password must contain an uppercase letter.';
      else if(!/[0-9]/.test(password))             errs.password='Password must contain a number.';
      if(confirm_password && password!==confirm_password) errs.confirm_password='Passwords do not match.';
      if(Object.keys(errs).length) return json(res,400,{ok:false,errors:errs});
      if(db.getUserByEmail(email)) return json(res,409,{ok:false,errors:{email:'This email is already registered.'}});
      try {
        const {id,verify_token}=db.createUser({full_name,email,password,phone,country});
        db.verifyEmail(verify_token); // auto-verify for demo
        const sess=db.createSession(id,req.ip,req.headers['user-agent']||'');
        db.updateLastLogin(id,req.ip);
        res.setHeader('Set-Cookie',`session_id=${sess.id};Path=/;HttpOnly;SameSite=Lax;Max-Age=2592000`);
        return json(res,201,{ok:true,redirect:'/dashboard',message:'Welcome to Wandra!'});
      } catch(e) { return json(res,500,{ok:false,message:'Server error.'}); }
    }

    if (route==='/api/auth/login' && method==='POST') {
      if (!(await rl(res,`login:${req.ip}`,10,900))) return;
      const body=await readBody(req);
      const {email,password}=body;
      if(!email||!password) return json(res,400,{ok:false,errors:{email:'Email and password required.'}});
      const u=db.getUserByEmail(email);
      if(!u||!db.verifyPassword(password,u.password)) {
        if(u) db.recordFailedLogin(email);
        return json(res,401,{ok:false,errors:{email:'Invalid email or password.'}});
      }
      if(db.isLocked(u)) return json(res,403,{ok:false,errors:{email:'Account temporarily locked. Try again in 15 minutes.'}});
      if(!u.is_active)   return json(res,403,{ok:false,errors:{email:'Account is disabled. Contact support.'}});
      const sess=db.createSession(u.id,req.ip,req.headers['user-agent']||'');
      db.updateLastLogin(u.id,req.ip);
      res.setHeader('Set-Cookie',`session_id=${sess.id};Path=/;HttpOnly;SameSite=Lax;Max-Age=2592000`);
      return json(res,200,{ok:true,redirect:'/dashboard',message:`Welcome back, ${u.full_name.split(' ')[0]}!`});
    }

    if (route==='/api/auth/logout' && method==='POST') {
      const token=req.cookies.session_id;
      if(token) db.deleteSession(token);
      res.setHeader('Set-Cookie','session_id=;Path=/;Max-Age=0;HttpOnly;SameSite=Lax');
      return json(res,200,{ok:true,redirect:'/'});
    }

    if (route==='/api/auth/forgot-password' && method==='POST') {
      if (!(await rl(res,`forgot:${req.ip}`,3,3600))) return;
      const {email}=await readBody(req);
      if(email) db.setResetToken(email);
      return json(res,200,{ok:true,message:'If that email exists, a reset link has been sent.'});
    }

    if (route==='/api/auth/reset-password' && method==='POST') {
      const {token,password,confirm_password}=await readBody(req);
      if(!token)              return json(res,400,{ok:false,message:'Token required.'});
      if(!password||password.length<8) return json(res,400,{ok:false,errors:{password:'Password too short.'}});
      if(password!==confirm_password)  return json(res,400,{ok:false,errors:{confirm_password:'Passwords do not match.'}});
      const ok=db.resetPassword(token,password);
      if(!ok) return json(res,400,{ok:false,message:'Reset link is invalid or expired.'});
      return json(res,200,{ok:true,redirect:'/login?reset=1',message:'Password reset successfully!'});
    }

    // ── Protected ───────────────────────────
    if (!user) return json(res,401,{ok:false,message:'Authentication required.'});

    // Me
    if (route==='/api/auth/me' && method==='GET') {
      const notifs=db.getUnreadCount(user.id);
      return json(res,200,{ok:true,user:{...safeUser(user),unread:notifs}});
    }

    // Profile
    if (route==='/api/profile' && method==='PATCH') {
      const body=await readBody(req);
      db.updateUser(user.id,body);
      return json(res,200,{ok:true,user:safeUser(db.getUserById(user.id))});
    }

    // Trips
    if (route==='/api/trips' && method==='GET')
      return json(res,200,{ok:true,trips:db.getUserTrips(user.id)});
    if (route==='/api/trips' && method==='POST') {
      const body=await readBody(req);
      if(!body.title||!body.destination) return json(res,400,{ok:false,message:'Title and destination required.'});
      db.createTrip(user.id,body);
      return json(res,201,{ok:true,trips:db.getUserTrips(user.id)});
    }
    if (route.match(/^\/api\/trips\/(\d+)$/) && method==='PATCH') {
      const id=parseInt(route.split('/')[3]);
      const body=await readBody(req);
      db.updateTrip(id,user.id,body);
      return json(res,200,{ok:true,trips:db.getUserTrips(user.id)});
    }
    if (route.match(/^\/api\/trips\/(\d+)$/) && method==='DELETE') {
      const id=parseInt(route.split('/')[3]);
      db.deleteTrip(id,user.id);
      return json(res,200,{ok:true,trips:db.getUserTrips(user.id)});
    }

    // Expenses
    if (route.match(/^\/api\/trips\/(\d+)\/expenses$/) && method==='GET') {
      const tid=parseInt(route.split('/')[3]);
      return json(res,200,{ok:true,expenses:db.getTripExpenses(tid),summary:db.getExpenseSummary(tid)});
    }
    if (route.match(/^\/api\/trips\/(\d+)\/expenses$/) && method==='POST') {
      const tid=parseInt(route.split('/')[3]);
      const body=await readBody(req);
      db.addExpense(user.id,tid,body);
      return json(res,201,{ok:true,expenses:db.getTripExpenses(tid),summary:db.getExpenseSummary(tid)});
    }
    if (route.match(/^\/api\/expenses\/(\d+)$/) && method==='DELETE') {
      const id=parseInt(route.split('/')[3]);
      db.deleteExpense(id,user.id);
      return json(res,200,{ok:true});
    }

    // Wishlist
    if (route==='/api/wishlist' && method==='GET')
      return json(res,200,{ok:true,wishlist:db.getUserWishlist(user.id)});
    if (route==='/api/wishlist' && method==='POST') {
      const body=await readBody(req);
      db.addWishlistItem(user.id,body.destination,body.price,body.image_url,body.notes);
      return json(res,201,{ok:true,wishlist:db.getUserWishlist(user.id)});
    }
    if (route==='/api/wishlist' && method==='DELETE') {
      const {destination}=await readBody(req);
      db.removeWishlistItem(user.id,destination);
      return json(res,200,{ok:true,wishlist:db.getUserWishlist(user.id)});
    }

    // Bookings
    if (route==='/api/bookings' && method==='GET')
      return json(res,200,{ok:true,bookings:db.getUserBookings(user.id)});
    if (route==='/api/bookings' && method==='POST') {
      const body=await readBody(req);
      if(!body.type||!body.destination||!body.amount) return json(res,400,{ok:false,message:'Type, destination, amount required.'});
      const booking=db.createBooking(user.id,body);
      return json(res,201,{ok:true,booking,bookings:db.getUserBookings(user.id)});
    }

    // Reviews
    if (route==='/api/reviews' && method==='GET')
      return json(res,200,{ok:true,reviews:db.getUserReviews(user.id)});
    if (route==='/api/reviews' && method==='POST') {
      const body=await readBody(req);
      if(!body.destination||!body.rating) return json(res,400,{ok:false,message:'Destination and rating required.'});
      db.addReview(user.id,body);
      return json(res,201,{ok:true,reviews:db.getUserReviews(user.id)});
    }
    if (route.startsWith('/api/reviews/dest/') && method==='GET') {
      const dest=decodeURIComponent(route.split('/api/reviews/dest/')[1]);
      return json(res,200,{ok:true,reviews:db.getDestinationReviews(dest)});
    }

    // Notifications
    if (route==='/api/notifications' && method==='GET')
      return json(res,200,{ok:true,notifications:db.getUserNotifications(user.id)});
    if (route==='/api/notifications/read' && method==='POST') {
      db.markNotificationsRead(user.id);
      return json(res,200,{ok:true});
    }

    // Activity
    if (route==='/api/activity' && method==='GET')
      return json(res,200,{ok:true,activity:db.getUserActivity(user.id)});

    // Sessions
    if (route==='/api/sessions' && method==='GET')
      return json(res,200,{ok:true,sessions:db.getActiveSessions(user.id)});
    if (route==='/api/sessions/all' && method==='DELETE') {
      db.deleteUserSessions(user.id);
      res.setHeader('Set-Cookie','session_id=;Path=/;Max-Age=0;HttpOnly');
      return json(res,200,{ok:true,redirect:'/login'});
    }

    // ── Admin ─────────────────────────────────
    if (route.startsWith('/api/admin/')) {
      if(!requireAdmin(user)) return json(res,403,{ok:false,message:'Admin only.'});
      if (route==='/api/admin/stats')     return json(res,200,{ok:true,...db.getAdminStats()});
      if (route==='/api/admin/users')     return json(res,200,{ok:true,users:db.getAllUsers(),total:db.getUserCount()});
      if (route==='/api/admin/trips')     return json(res,200,{ok:true,trips:db.getAllTrips(),total:db.getTripCount()});
      if (route==='/api/admin/bookings')  return json(res,200,{ok:true,bookings:db.getAllBookings(),total:db.getBookingCount(),revenue:db.getTotalRevenue()});
      if (route==='/api/admin/activity')  return json(res,200,{ok:true,activity:db.getAllActivity()});
      if (route==='/api/admin/signups')   return json(res,200,{ok:true,signups:db.getSignupsByDay()});
      if (route==='/api/admin/destinations') return json(res,200,{ok:true,destinations:db.getTopDestinations()});
      if (route.match(/^\/api\/admin\/users\/(\d+)\/toggle$/) && method==='POST') {
        const id=parseInt(route.split('/')[4]);
        const u=db.getUserById(id);
        if(u) db.setUserActive(id,!u.is_active);
        return json(res,200,{ok:true,users:db.getAllUsers()});
      }
    }

    return json(res,404,{ok:false,message:'API endpoint not found.'});
  }

  // ── 404 catch-all ─────────────────────────────
  serveView(res,'404',404);
});

server.listen(PORT,()=>{
  console.log(`\n✦ Wandra running at http://localhost:${PORT}`);
  console.log('  Pages: /  /login  /signup  /dashboard  /bookings  /admin');
  console.log('  Default admin: admin@wandra.com / Admin@Wandra1\n');
});

module.exports = server;