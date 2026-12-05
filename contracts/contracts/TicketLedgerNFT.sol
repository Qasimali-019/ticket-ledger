// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title TicketLedgerNFT (v2)
 * @notice One ERC-721 token per TicketLedger ticket (Polygon Amoy testnet prototype).
 *
 * What the contract itself enforces, whoever calls it:
 *  - Only authorized operators (the TicketLedger relayer) or the owner can mint, invalidate or mark tickets used.
 *  - One token per event seat key (`eventId-seatId`).
 *  - Tokens can NOT move through the standard ERC-721 functions: transferFrom, safeTransferFrom, approve and
 *    setApprovalForAll are disabled. The only way a token changes owner is `transferWithAuthorization`, which
 *    requires an EIP-712 signature from the CURRENT OWNER's key over (tokenId, to, price, nonce, deadline).
 *  - That path rejects invalidated or used tickets, replays (per-token nonce), expired authorizations and any
 *    price above the resale cap: 110% of the original price, stored at mint.
 *  - Tokens are never burned: a refunded or cancelled ticket is invalidated, so its history stays readable.
 *
 * Prices are integers in the smallest unit of PRICE_CURRENCY (PKR paisa: 3,000.00 PKR = 300000). A price of 0
 * means a gift / peer-to-peer transfer. The contract cannot read TicketLedger's database: refunds, cancellations
 * and gate admissions are synchronized to it by an operator calling `invalidateTicket` / `markUsed`.
 */
contract TicketLedgerNFT is ERC721URIStorage, Ownable, ReentrancyGuard, EIP712 {
    string public constant PRICE_CURRENCY = "PKR";
    uint8 public constant PRICE_DECIMALS = 2;
    uint256 public constant RESALE_CAP_BPS = 11000; // 110.00%

    bytes32 public constant TRANSFER_TYPEHASH =
        keccak256("TicketTransfer(uint256 tokenId,address to,uint256 price,uint256 nonce,uint256 deadline)");

    struct TicketData {
        uint256 tokenId;
        string eventId;
        string tierId;
        string seatId;
        uint256 originalPrice; // smallest unit of PRICE_CURRENCY
        uint256 resalePriceCap; // originalPrice * 110%
        bytes32 ticketHash; // fingerprint of the off-chain ticket record (no personal data)
        bool isInvalidated;
        uint256 mintedAt;
        bool isUsed; // admitted at the gate
        uint32 transferCount;
    }

    uint256 private _nextTokenId;
    bool private _transferUnlocked; // true only inside transferWithAuthorization

    mapping(uint256 => TicketData) public tickets;
    mapping(string => uint256) public seatToTokenId;
    mapping(address => bool) public authorizedMinters;
    mapping(uint256 => uint256) public transferNonces;

    event TicketMinted(uint256 indexed tokenId, address indexed to, string eventId, string seatId, uint256 originalPrice, uint256 resalePriceCap);
    event TicketTransferred(uint256 indexed tokenId, address indexed from, address indexed to, uint256 price, bool isResale);
    event TicketInvalidated(uint256 indexed tokenId, string reason);
    event TicketUsed(uint256 indexed tokenId);
    event MinterStatusUpdated(address indexed minter, bool status);

    error NotAuthorizedOperator();
    error TransfersRestricted();
    error ApprovalsDisabled();
    error BurnDisabled();
    error NonexistentToken(uint256 tokenId);
    error SeatAlreadyMinted(string seatKey);
    error TicketIsInvalidated(uint256 tokenId);
    error TicketIsUsed(uint256 tokenId);
    error ResalePriceAboveCap(uint256 price, uint256 cap);
    error AuthorizationExpired();
    error InvalidRecipient();
    error InvalidOwnerSignature();
    error ArrayLengthMismatch();

    modifier onlyMinterOrOwner() {
        if (msg.sender != owner() && !authorizedMinters[msg.sender]) revert NotAuthorizedOperator();
        _;
    }

    constructor(address initialOwner)
        ERC721("TicketLedger NFT Ticket", "TLT")
        Ownable(initialOwner)
        EIP712("TicketLedgerNFT", "2")
    {
        _nextTokenId = 1;
        authorizedMinters[initialOwner] = true;
    }

    // ---------------------------------------------------------------- operators

    function setMinterStatus(address minter, bool status) external onlyOwner {
        authorizedMinters[minter] = status;
        emit MinterStatusUpdated(minter, status);
    }

    // ---------------------------------------------------------------- minting

    function mintTicket(
        address recipient,
        string calldata tokenURI,
        string calldata eventId,
        string calldata tierId,
        string calldata seatId,
        uint256 originalPrice,
        bytes32 ticketHash
    ) external onlyMinterOrOwner nonReentrant returns (uint256) {
        return _mintOne(recipient, tokenURI, eventId, tierId, seatId, originalPrice, ticketHash);
    }

    function batchMintTickets(
        address[] calldata recipients,
        string[] calldata tokenURIs,
        string calldata eventId,
        string[] calldata tierIds,
        string[] calldata seatIds,
        uint256[] calldata prices,
        bytes32[] calldata ticketHashes
    ) external onlyMinterOrOwner nonReentrant returns (uint256[] memory ids) {
        uint256 count = recipients.length;
        if (
            tokenURIs.length != count || tierIds.length != count || seatIds.length != count ||
            prices.length != count || ticketHashes.length != count
        ) revert ArrayLengthMismatch();
        ids = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            ids[i] = _mintOne(recipients[i], tokenURIs[i], eventId, tierIds[i], seatIds[i], prices[i], ticketHashes[i]);
        }
    }

    function _mintOne(
        address recipient,
        string calldata tokenURI,
        string calldata eventId,
        string calldata tierId,
        string calldata seatId,
        uint256 originalPrice,
        bytes32 ticketHash
    ) private returns (uint256 tokenId) {
        if (recipient == address(0)) revert InvalidRecipient();
        string memory seatKey = string.concat(eventId, "-", seatId);
        if (seatToTokenId[seatKey] != 0) revert SeatAlreadyMinted(seatKey);
        tokenId = _nextTokenId++;
        uint256 cap = (originalPrice * RESALE_CAP_BPS) / 10000;
        tickets[tokenId] = TicketData({
            tokenId: tokenId,
            eventId: eventId,
            tierId: tierId,
            seatId: seatId,
            originalPrice: originalPrice,
            resalePriceCap: cap,
            ticketHash: ticketHash,
            isInvalidated: false,
            mintedAt: block.timestamp,
            isUsed: false,
            transferCount: 0
        });
        seatToTokenId[seatKey] = tokenId;
        _safeMint(recipient, tokenId);
        _setTokenURI(tokenId, tokenURI);
        emit TicketMinted(tokenId, recipient, eventId, seatId, originalPrice, cap);
    }

    // ---------------------------------------------------------------- controlled transfer and resale

    /**
     * @notice Moves a ticket to `to`, authorized by the current owner's EIP-712 signature. `price` is the resale
     * price in the smallest currency unit (0 for a gift / peer-to-peer transfer) and must not exceed the cap.
     * Submitted by an operator (the relayer pays the gas), but the operator cannot move a token without the
     * owner's signature, and nobody can exceed the cap or move an invalidated or used ticket.
     */
    function transferWithAuthorization(uint256 tokenId, address to, uint256 price, uint256 deadline, bytes calldata signature)
        external
        onlyMinterOrOwner
        nonReentrant
    {
        address from = _requireOwned(tokenId);
        TicketData storage t = tickets[tokenId];
        if (t.isInvalidated) revert TicketIsInvalidated(tokenId);
        if (t.isUsed) revert TicketIsUsed(tokenId);
        if (block.timestamp > deadline) revert AuthorizationExpired();
        if (to == address(0) || to == from) revert InvalidRecipient();
        if (price > t.resalePriceCap) revert ResalePriceAboveCap(price, t.resalePriceCap);

        uint256 nonce = transferNonces[tokenId];
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(TRANSFER_TYPEHASH, tokenId, to, price, nonce, deadline)));
        if (ECDSA.recover(digest, signature) != from) revert InvalidOwnerSignature();
        transferNonces[tokenId] = nonce + 1;

        _transferUnlocked = true;
        _transfer(from, to, tokenId);
        _transferUnlocked = false;
        t.transferCount += 1;
        emit TicketTransferred(tokenId, from, to, price, price > 0);
    }

    /** @notice The EIP-712 digest an owner signs for `transferWithAuthorization` (for off-chain signers and tests). */
    function transferDigest(uint256 tokenId, address to, uint256 price, uint256 deadline) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(TRANSFER_TYPEHASH, tokenId, to, price, transferNonces[tokenId], deadline)));
    }

    // ---------------------------------------------------------------- state synchronized from TicketLedger

    /** @notice Refund, cancellation or reissue: the token can no longer move and gates must refuse it. */
    function invalidateTicket(uint256 tokenId, string calldata reason) external onlyMinterOrOwner {
        _requireOwned(tokenId);
        tickets[tokenId].isInvalidated = true;
        emit TicketInvalidated(tokenId, reason);
    }

    /** @notice Admitted at the gate: a used ticket can no longer be transferred or resold. */
    function markUsed(uint256 tokenId) external onlyMinterOrOwner {
        _requireOwned(tokenId);
        if (tickets[tokenId].isInvalidated) revert TicketIsInvalidated(tokenId);
        tickets[tokenId].isUsed = true;
        emit TicketUsed(tokenId);
    }

    // ---------------------------------------------------------------- reads

    function validateResalePrice(uint256 tokenId, uint256 attemptedPrice) external view returns (bool) {
        _requireOwned(tokenId);
        TicketData memory t = tickets[tokenId];
        return !t.isInvalidated && !t.isUsed && attemptedPrice <= t.resalePriceCap;
    }

    function getTicketDetails(uint256 tokenId)
        external
        view
        returns (
            string memory eventId,
            string memory tierId,
            string memory seatId,
            uint256 originalPrice,
            uint256 resalePriceCap,
            bool isInvalidated,
            address currentOwner
        )
    {
        currentOwner = _requireOwned(tokenId);
        TicketData memory t = tickets[tokenId];
        return (t.eventId, t.tierId, t.seatId, t.originalPrice, t.resalePriceCap, t.isInvalidated, currentOwner);
    }

    /** @notice Everything a gate or verifier needs in one call. */
    function ticketState(uint256 tokenId)
        external
        view
        returns (address currentOwner, bool isInvalidated, bool isUsed, bytes32 ticketHash, uint256 nonce, uint32 transferCount)
    {
        currentOwner = _requireOwned(tokenId);
        TicketData memory t = tickets[tokenId];
        return (currentOwner, t.isInvalidated, t.isUsed, t.ticketHash, transferNonces[tokenId], t.transferCount);
    }

    // ---------------------------------------------------------------- standard ERC-721 paths closed

    /// Every ownership change passes here: only minting and transferWithAuthorization may move a token.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (to == address(0)) revert BurnDisabled();
        if (from != address(0) && !_transferUnlocked) revert TransfersRestricted();
        return super._update(to, tokenId, auth);
    }

    function approve(address, uint256) public pure override(ERC721, IERC721) {
        revert ApprovalsDisabled();
    }

    function setApprovalForAll(address, bool) public pure override(ERC721, IERC721) {
        revert ApprovalsDisabled();
    }
}
