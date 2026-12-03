# Multi-Account Discord Selfbot Stream Viewer

Room-stay bots and screen-share viewers—perfect for boosting a streamer's badge progress.



<p align="center">
  <img src="https://imgs.search.brave.com/01v5UFK28juMswm_ybIR6kscZO_5_7YwSYq1YRiVtlk/rs:fit:860:0:0:0/g:ce/aHR0cHM6Ly93YWxs/cGFwZXJjYXZlLmNv/bS93cC93cDE1NzIw/MDQ1LnBuZw" width="100%" alt="Dashboard Preview">
</p>

## Screenshots

<!-- Dashboard Screenshot -->
<p align="center">
  <img src="https://cdn.discordapp.com/attachments/1568153147870937110/1578012496416079873/image.png?ex=6b12a629&is=6b1154a9&hm=76b84c0be4f8150f6de67bfef849fef8ceb380018a81502a237517b211f44d83" width="100%" alt="Dashboard">
</p>

## Features

- **Dashboard Monitoring** — Web-based dashboard for monitoring account and streaming status.
- **Custom Port** — Configurable dashboard port.
- **Auto Reconnect** — Automatically reconnects when a connection is interrupted.
- **Configurable Reconnect Delay** — Adjustable delay between reconnection attempts.
- **Multi-Account Support** — Manage multiple Discord accounts simultaneously.
- **Streamer Badge Support** — Designed for supporting Discord streamer badge activities.
#### How to Get A Token ?
Want to get a token? Log in to [Discord via Chrome](https://discord.com/app). Press Ctrl + Shift + I, then run this code.
```
window.webpackChunkdiscord_app.push([
	[Symbol()],
	{},
	req => {
		if (!req.c) return;
		for (let m of Object.values(req.c)) {
			try {
				if (!m.exports || m.exports === window) continue;
				if (m.exports?.getToken) return copy(m.exports.getToken());
				for (let ex in m.exports) {
					if (m.exports?.[ex]?.getToken && m.exports[ex][Symbol.toStringTag] !== 'IntlMessagesProxy') return copy(m.exports[ex].getToken());
				}
			} catch {}
		}
	},
]);

window.webpackChunkdiscord_app.pop();
console.log('%cWorked!', 'font-size: 50px');
console.log(`%cYou now have your token in the clipboard!`, 'font-size: 16px');
```
### Library
- discord.js-selfbot-youtsuho-v13
- dotenv

### Setup
```
git clone https://github.com/lanzzhanzz/viewer-sharecreen-selfbot
npm install
cp .env.example .env
```
### Run
```
npm run check
npm start
```
Run 24 on Ubuntu Server (if you want)
```
sudo npm install -g pm2   
pm2 start npm --name "app name" -- start
```
## Disclaimer

This project is provided for educational and personal use. Using selfbots may violate Discord's Terms of Service. Users are responsible for understanding and complying with Discord's policies.

## License

See the repository for license information. 
