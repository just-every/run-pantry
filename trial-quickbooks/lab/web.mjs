// web WORD [...]     the browser on this desk (WEB_PORT)
const [verb, ...args] = process.argv.slice(2)
if (!verb) console.log(`web open ADDRESS        open a page (a full address, or a path such as /app)
web look                read the page again
web click "WORDS"       press the button or link with these words
web type "FIELD" "TEXT"   fill in a field
web choose "FIELD" "OPTION"
web back · web more (the rest of a long page) · web picture FILE.png`)
else console.log(await (await fetch(`http://127.0.0.1:${process.env.WEB_PORT}`, { method: 'POST', body: JSON.stringify({ verb, args }) })).text())
