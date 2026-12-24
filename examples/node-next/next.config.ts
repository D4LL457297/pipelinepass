import type { NextConfig } from 'next';

// next start reads this file again, in an image without the development packages
const config: NextConfig = { poweredByHeader: false };

export default config;
