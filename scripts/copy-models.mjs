import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve(process.cwd(), 'node_modules/@vladmandic/face-api/model');
const destDir = path.resolve(process.cwd(), 'public/static/models');

if (!fs.existsSync(srcDir)) {
  console.error('No se encontró node_modules/@vladmandic/face-api/model');
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });

const prefixes = [
  'tiny_face_detector_model',
  'face_landmark_68_model',
  'face_recognition_model',
];

let copied = 0;
for (const file of fs.readdirSync(srcDir)) {
  if (prefixes.some((p) => file.startsWith(p))) {
    fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
    copied++;
  }
}

console.log(`Modelos copiados a public/static/models/: ${copied} archivos.`);
