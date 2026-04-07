function isLoggedIn(req, res, next) {
  if (req.session.userId) {
    return next();
  }
  res.redirect('/login');
}

function requireAdmin(req, res, next) {
  if (req.session.userId && req.session.role === 'admin') {
    return next();
  }
  res.status(403).send('Access denied. Admin only.');
}

function isActiveUser(req, res, next) {
  if (req.session.userId && req.session.is_active) {
    return next();
  }
  res.redirect('/login?inactive=1');
}

module.exports = {
  isLoggedIn,
  requireAdmin,
  isActiveUser
};

