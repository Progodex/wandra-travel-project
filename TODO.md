# Travel Project MongoDB Migration - Remove SQL/Chatbot Backend

## Completed Steps:
1. ✅ Create this TODO.md
2. ✅ Remove `wandra/chatbot.js` 
3. ✅ Remove `wandra/db/mysql.js`
4. ✅ Remove `wandra/wandra.db`
5. ✅ Remove `database.js` (root)
6. ✅ Edit `wandra/server.js` - remove mysql requires
7. ✅ Edit `wandra/routes/auth.js` - remove mysql db/queries
8. ✅ Edit `wandra/package.json` - remove mysql2/sqlite3 deps, add mongoose
9. ⏳ Edit `server.js` (root) - remove chatbot code
10. ⏳ Edit `wandra/server.js` - remove chatbot code
11. ⏳ Install MongoDB: `npm i mongoose`
12. ⏳ Create `db/mongodb.js` with Mongoose models
13. ⏳ Migrate auth.js to Mongo
14. ⏳ Test: `node server.js`

## Notes:
- Backend SQL/Chatbot removed
- Ready for MongoDB setup
- Run `npm install` to update deps
- Focus: Root server.js as primary app

