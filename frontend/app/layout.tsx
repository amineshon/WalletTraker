export const metadata = {
	title: "Mnemonic Finder",
	description: "Try mnemonic word orders and derive ETH address",
};

import "./globals.css";
import {NextUIProvider} from "@nextui-org/react";
import { Inter } from "next/font/google";

const inter = Inter({ subsets: ["latin"] });

export default function RootLayout({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en" dir="ltr">
			<body className={`${inter.className} bg-zinc-950 text-zinc-50 antialiased`}>
				<NextUIProvider>{children}</NextUIProvider>
			</body>
		</html>
	);
}
