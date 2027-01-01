
const puppeteer = require('puppeteer');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('canvas');
const cron = require('node-cron');
const sharp = require('sharp');

const app = express();
const PORT = process.env.PORT || 10000;

const IMAGE_PATH = path.join(__dirname, 'radar-latest.png');
const CROP_BOTTOM_PX = 70;
const MAX_IMAGE_BYTES = 500 * 1024;

let isFetching = false;

async function fetchRadar() {
    if (isFetching) {
        console.log('Radar fetch already running. Skipping.');
        return false;
    }

    isFetching = true;

    let browser = null;
    let page = null;

    try {
        console.log('Fetching radar image...');

        browser = await puppeteer.launch({
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-gpu',
                '--disable-software-rasterizer',
                '--disable-dev-shm-usage',
                '--disable-extensions',
                '--disable-background-networking',
                '--disable-sync',
                '--no-first-run',
                '--no-default-browser-check'
            ]
        });

        page = await browser.newPage();

        await page.setViewport({
            width: 800,
            height: 600
        });

        await page.goto(
            'https://nowcast.meteo.noa.gr/el/radar/',
            {
                waitUntil: 'domcontentloaded',
                timeout: 60000
            }
        );

        await new Promise(resolve => setTimeout(resolve, 10000));

        try {
            await page.evaluate(() => {
                const cookie = document.querySelector(
                    '#cookiescript_accept'
                );

                if (cookie) cookie.click();
            });
        } catch (e) {
            console.log('No cookie popup found');
        }

        const screenshotBuffer = await page.screenshot({
            type: 'png'
        });

        await page.close();
        page = null;

        const img = await loadImage(screenshotBuffer);

        const croppedWidth = img.width;
        const croppedHeight = img.height - CROP_BOTTOM_PX;

        if (croppedHeight <= 0) {
            throw new Error('Invalid crop size');
        }

        // Preserve original dimensions.
        const canvas = createCanvas(
            croppedWidth,
            croppedHeight
        );

        const ctx = canvas.getContext('2d');

        ctx.drawImage(
            img,
            0,
            0,
            croppedWidth,
            croppedHeight,
            0,
            0,
            croppedWidth,
            croppedHeight
        );

        // Add Athens timestamp.
        ctx.font = '20px sans-serif';
        ctx.fillStyle = 'yellow';

        const now = new Date();

        const athensTime = now.toLocaleString('el-GR', {
            timeZone: 'Europe/Athens'
        });

        const [date, time] = athensTime.split(', ');

        ctx.fillText(
            `${date} ${time}`,
            10,
            30
        );

        // Original PNG.
        const originalBuffer = canvas.toBuffer('image/png', {
            compressionLevel: 9
        });

        let imageBuffer = originalBuffer;

        // Try PNG palette optimization.
        // Dimensions remain unchanged.
        for (let quality = 95; quality >= 80; quality -= 5) {

            const optimized = await sharp(originalBuffer)
                .png({
                    palette: true,
                    quality: quality,
                    effort: 10,
                    compressionLevel: 9
                })
                .toBuffer();

            console.log(
                `PNG optimization quality ${quality}: ` +
                `${(optimized.length / 1024).toFixed(1)} KB`
            );

            if (optimized.length <= MAX_IMAGE_BYTES) {
                imageBuffer = optimized;
                break;
            }
        }

        console.log(
            `Final radar image: ` +
            `${(imageBuffer.length / 1024).toFixed(1)} KB`
        );

        console.log(
            `Dimensions: ${canvas.width}x${canvas.height}`
        );

        if (imageBuffer.length > MAX_IMAGE_BYTES) {
            console.warn(
                '500 KB target not achieved. ' +
                'Keeping the best available PNG.'
            );
        }

        // Save atomically.
        const tempPath = `${IMAGE_PATH}.tmp`;

        await fs.promises.writeFile(tempPath, imageBuffer);
        await fs.promises.rename(tempPath, IMAGE_PATH);

        console.log('Radar image saved successfully.');

        return true;

    } catch (err) {
        console.error('Error fetching radar:', err);
        return false;

    } finally {
        if (page) {
            try {
                await page.close();
            } catch (e) {
                console.log('Error closing page:', e.message);
            }
        }

        if (browser) {
            try {
                await browser.close();
            } catch (e) {
                console.log('Error closing browser:', e.message);
            }
        }

        isFetching = false;

        console.log('Radar fetch finished. Resources released.');
    }
}

// Radar image endpoint.
// Browser cache: 5 minutes.
app.get('/radar-latest.png', (req, res) => {

    if (!fs.existsSync(IMAGE_PATH)) {
        return res.status(404).send('Image not found yet.');
    }

    res.setHeader(
        'Cache-Control',
        'public, max-age=300, must-revalidate'
    );

    res.sendFile(IMAGE_PATH);
});

// Other static files.
app.use(express.static(__dirname, {
    index: false,
    setHeaders: (res, filePath) => {

        if (path.basename(filePath) !== 'radar-latest.png') {
            res.setHeader(
                'Cache-Control',
                'public, max-age=3600'
            );
        }
    }
}));

// Manual update endpoint.
app.get('/update', async (req, res) => {

    if (isFetching) {
        return res.status(429).send(
            'Radar update already in progress.'
        );
    }

    console.log('Manual update requested...');

    const success = await fetchRadar();

    if (success) {
        res.send('Radar updated successfully!');
    } else {
        res.status(500).send('Radar update failed.');
    }
});

// Automatic update every 10 minutes.
cron.schedule('*/10 * * * *', () => {

    console.log('10-minute radar update triggered.');

    fetchRadar();
});

// Start server.
app.listen(PORT, () => {

    console.log(`Server running on port ${PORT}`);

    fetchRadar();
});
