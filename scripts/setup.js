// Downloads/updates yt-dlp and checks ffmpeg + voice dependencies.
import { generateDependencyReport } from '@discordjs/voice';
import { prepareBinaries, FFMPEG_PATH, YTDLP_PATH } from '../src/music/binaries.js';

await prepareBinaries();
console.log(`\nffmpeg: ${FFMPEG_PATH}\nyt-dlp: ${YTDLP_PATH}\n`);
console.log(generateDependencyReport());
console.log('\n✅ Setup complete. Next: fill in .env, then run `npm start`.');
