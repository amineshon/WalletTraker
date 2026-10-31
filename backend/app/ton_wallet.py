import hashlib
import hmac
from typing import List, Optional

from mnemonic import Mnemonic
from nacl.signing import SigningKey
from pytoniq_core import Address, Builder, Cell
from pytoniq_core.crypto.keys import mnemonic_is_valid, mnemonic_to_private_key
from pytoniq_core.tlb.account import StateInit

# Standard wallet code BOCs. v3r2 and v4r2 match tonsdk; v5r1 matches @ton/ton.
_V3_CODE = Cell.one_from_boc(
    "b5ee9c724101010100710000deff0020dd2082014c97ba218201339cbab19f71b0ed44d0d31fd31f31d70bffe304e0a4f2608308d71820d31fd31fd31ff82313bbf263ed44d0d31fd31fd3ffd15132baf2a15144baf2a204f901541055f910f2a3f8009320d74a96d307d402fb00e8d101a4c8cb1fcb1fcbffc9ed5410bd6dad"
)
_V4_CODE = Cell.one_from_boc(
    "b5ee9c72410214010002d4000114ff00f4a413f4bcf2c80b01020120020f020148030602e6d001d0d3032171b0925f04e022d749c120925f04e002d31f218210706c7567bd22821064737472bdb0925f05e003fa403020fa4401c8ca07cbffc9d0ed44d0810140d721f404305c810108f40a6fa131b3925f07e005d33fc8258210706c7567ba923830e30d03821064737472ba925f06e30d0405007801fa00f40430f8276f2230500aa121bef2e0508210706c7567831eb17080185004cb0526cf1658fa0219f400cb6917cb1f5260cb3f20c98040fb0006008a5004810108f45930ed44d0810140d720c801cf16f400c9ed540172b08e23821064737472831eb17080185005cb055003cf1623fa0213cb6acb1fcb3fc98040fb00925f03e2020120070e020120080d020158090a003db29dfb513420405035c87d010c00b23281f2fff274006040423d029be84c600201200b0c0019adce76a26840206b90eb85ffc00019af1df6a26840106b90eb858fc00011b8c97ed44d0d70b1f80059bd242b6f6a2684080a06b90fa0218470d4080847a4937d29910ce6903e9ff9837812801b7810148987159f318404f8f28308d71820d31fd31fd31f02f823bbf264ed44d0d31fd31fd3fff404d15143baf2a15151baf2a205f901541064f910f2a3f80024a4c8cb1f5240cb1f5230cbff5210f400c9ed54f80f01d30721c0009f6c519320d74a96d307d402fb00e830e021c001e30021c002e30001c0039130e30d03a4c8cb1f12cb1fcbff10111213006ed207fa00d4d422f90005c8ca0715cbffc9d077748018c8cb05cb0222cf165005fa0214cb6b12ccccc973fb00c84014810108f451f2a7020070810108d718fa00d33fc8542047810108f451f2a782106e6f746570748018c8cb05cb025006cf165004fa0214cb6a12cb1fcb3fc973fb0002006c810108d718fa00d33f305224810108f459f2a782106473747270748018c8cb05cb025005cf165003fa0213cb6acb1f12cb3fc973fb00000af400c9ed5408f8e528"
)
_V5_CODE = Cell.one_from_boc(
    "b5ee9c7241021401000281000114ff00f4a413f4bcf2c80b01020120020d020148030402dcd020d749c120915b8f6320d70b1f2082106578746ebd21821073696e74bdb0925f03e082106578746eba8eb48020d72101d074d721fa4030fa44f828fa443058bd915be0ed44d0810141d721f4058307f40e6fa1319130e18040d721707fdb3ce03120d749810280b99130e070e2100f020120050c020120060902016e07080019adce76a2684020eb90eb85ffc00019af1df6a2684010eb90eb858fc00201480a0b0017b325fb51341c75c875c2c7e00011b262fb513435c280200019be5f0f6a2684080a0eb90fa02c0102f20e011e20d70b1f82107369676ebaf2e08a7f0f01e68ef0eda2edfb218308d722028308d723208020d721d31fd31fd31fed44d0d200d31f20d31fd3ffd70a000af90140ccf9109a28945f0adb31e1f2c087df02b35007b0f2d0845125baf2e0855036baf2e086f823bbf2d0882292f800de01a47fc8ca00cb1f01cf16c9ed542092f80fde70db3cd81003f6eda2edfb02f404216e926c218e4c0221d73930709421c700b38e2d01d72820761e436c20d749c008f2e09320d74ac002f2e09320d71d06c712c2005230b0f2d089d74cd7393001a4e86c128407bbf2e093d74ac000f2e093ed55e2d20001c000915be0ebd72c08142091709601d72c081c12e25210b1e30f20d74a111213009601fa4001fa44f828fa443058baf2e091ed44d0810141d718f405049d7fc8ca0040048307f453f2e08b8e14038307f45bf2e08c22d70a00216e01b3b0f2d090e2c85003cf1612f400c9ed54007230d72c08248e2d21f2e092d200ed44d0d2005113baf2d08f54503091319c01810140d721d70a00f2e08ee2c8ca0058cf16c9ed5493f2c08de20010935bdb31e1d74cd0b4d6c35e"
)

_V4_WALLET_ID = 698983191
_V5_MAINNET_WALLET_ID = 2147483409


def _contract_address(code: Cell, data: Cell) -> str:
    state = StateInit(code=code, data=data).serialize()
    return Address((0, state.hash)).to_str(
        is_user_friendly=True,
        is_url_safe=True,
        is_bounceable=False,
        is_test_only=False,
    )


def _wallet_data(public_key: bytes, version: str) -> Cell:
    if version == "v3":
        return Builder().store_uint(0, 32).store_uint(_V4_WALLET_ID, 32).store_bytes(public_key).end_cell()
    if version == "v4":
        return (
            Builder()
            .store_uint(0, 32)
            .store_uint(_V4_WALLET_ID, 32)
            .store_bytes(public_key)
            .store_bit(0)
            .end_cell()
        )
    return (
        Builder()
        .store_uint(1, 1)
        .store_uint(0, 32)
        .store_int(_V5_MAINNET_WALLET_ID, 32)
        .store_bytes(public_key)
        .store_bit(0)
        .end_cell()
    )


def addresses_for_public_key(public_key: bytes, suffix: str = "") -> List[dict]:
    extra = f" {suffix}" if suffix else ""
    codes = (("v5", _V5_CODE), ("v4", _V4_CODE), ("v3", _V3_CODE))
    return [
        {
            "label": f"TON {version}{extra}",
            "address": _contract_address(code, _wallet_data(public_key, version)),
        }
        for version, code in codes
    ]


def _slip10_ed25519(seed: bytes, indexes: List[int]) -> bytes:
    derived = hmac.new(b"ed25519 seed", seed, hashlib.sha512).digest()
    key, chain = derived[:32], derived[32:]
    for index in indexes:
        hardened = index | 0x80000000
        data = b"\x00" + key + hardened.to_bytes(4, "big")
        derived = hmac.new(chain, data, hashlib.sha512).digest()
        key, chain = derived[:32], derived[32:]
    return key


def native_public_key(words: List[str]) -> Optional[bytes]:
    if not mnemonic_is_valid(words):
        return None
    public_key, _secret = mnemonic_to_private_key(words)
    return public_key


def bip39_public_key(words: List[str], passphrase: str) -> Optional[bytes]:
    phrase = " ".join(words)
    if not Mnemonic("english").check(phrase):
        return None
    seed = Mnemonic("english").to_seed(phrase, passphrase or "")
    secret = _slip10_ed25519(seed, [44, 607, 0])
    return SigningKey(secret).verify_key.encode()


def derive_ton_accounts(
    words: List[str],
    passphrase: str = "",
    include_native: bool = True,
    include_bip39: bool = True,
) -> List[dict]:
    rows: List[dict] = []
    seen = set()
    native_key = None

    def add(public_key: bytes, suffix: str) -> None:
        for row in addresses_for_public_key(public_key, suffix):
            if row["address"] in seen:
                continue
            seen.add(row["address"])
            rows.append(row)

    if include_native:
        native_key = native_public_key(words)
        if native_key:
            add(native_key, "")
    if include_bip39:
        bip39_key = bip39_public_key(words, passphrase)
        if bip39_key and bip39_key != native_key:
            add(bip39_key, "BIP39" if native_key else "")
    return rows
