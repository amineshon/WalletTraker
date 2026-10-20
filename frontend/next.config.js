/** @type {import('next').NextConfig} */
const nextConfig = {
	output: "standalone",
	transpilePackages: ["@heroui/react"],
};

module.exports = nextConfig;
