module.exports = {
	content: [
		"./app/**/*.{js,ts,jsx,tsx}",
		"./components/**/*.{js,ts,jsx,tsx}",
		"./node_modules/@nextui-org/**/*.{js,ts,jsx,tsx}"
	],
	theme: {
		extend: {}
	},
	plugins: [require("@nextui-org/react")]
};
