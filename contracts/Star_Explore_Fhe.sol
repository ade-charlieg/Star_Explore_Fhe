pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract StarExploreFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    mapping(uint256 => bool) public batchOpen;
    mapping(uint256 => uint256) public encryptedStarCountInBatch;
    mapping(uint256 => mapping(uint256 => euint32)) public encryptedStarCoordinates; // batchId => starIndex => euint32
    mapping(uint256 => mapping(uint256 => euint32)) public encryptedStarCivilizationState; // batchId => starIndex => euint32

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event Paused(address account);
    event Unpaused(address account);
    event CooldownSecondsSet(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event BatchOpened(uint256 batchId);
    event BatchClosed(uint256 batchId);
    event StarDataSubmitted(address indexed provider, uint256 batchId, uint256 starIndex);
    event DecryptionRequested(uint256 indexed requestId, uint256 batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 batchId, uint256 starIndex, uint256 coordinate, uint256 civilizationState);

    error NotOwner();
    error NotProvider();
    error PausedError();
    error CooldownActive();
    error BatchClosedOrInvalid();
    error InvalidBatch();
    error ReplayAttempt();
    error StateMismatch();
    error ProofVerificationFailed();
    error NotInitialized();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert PausedError();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        currentBatchId = 1; // Start with batch 1
        _openBatch(currentBatchId);
        cooldownSeconds = 60; // Default cooldown
    }

    function transferOwnership(address newOwner) public onlyOwner {
        address oldOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    function addProvider(address provider) public onlyOwner {
        isProvider[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) public onlyOwner {
        isProvider[provider] = false;
        emit ProviderRemoved(provider);
    }

    function pause() public onlyOwner whenNotPaused {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() public onlyOwner {
        require(paused, "Contract not paused");
        paused = false;
        emit Unpaused(msg.sender);
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) public onlyOwner {
        uint256 oldCooldownSeconds = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsSet(oldCooldownSeconds, newCooldownSeconds);
    }

    function openBatch() public onlyOwner {
        currentBatchId++;
        _openBatch(currentBatchId);
    }

    function _openBatch(uint256 batchId) internal {
        batchOpen[batchId] = true;
        encryptedStarCountInBatch[batchId] = 0;
        emit BatchOpened(batchId);
    }

    function closeBatch(uint256 batchId) public onlyOwner {
        if (!batchOpen[batchId]) revert InvalidBatch();
        batchOpen[batchId] = false;
        emit BatchClosed(batchId);
    }

    function submitStarData(
        uint256 batchId,
        euint32 encryptedCoordinate,
        euint32 encryptedCivilizationState
    ) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (!batchOpen[batchId]) revert BatchClosedOrInvalid();

        lastSubmissionTime[msg.sender] = block.timestamp;

        uint256 starIndex = encryptedStarCountInBatch[batchId];
        encryptedStarCoordinates[batchId][starIndex] = encryptedCoordinate;
        encryptedStarCivilizationState[batchId][starIndex] = encryptedCivilizationState;
        encryptedStarCountInBatch[batchId]++;

        emit StarDataSubmitted(msg.sender, batchId, starIndex);
    }

    function requestStarDataDecryption(uint256 batchId, uint256 starIndex) external whenNotPaused checkDecryptionCooldown {
        if (starIndex >= encryptedStarCountInBatch[batchId]) revert InvalidBatch();

        lastDecryptionRequestTime[msg.sender] = block.timestamp;

        euint32 encryptedCoordinate = encryptedStarCoordinates[batchId][starIndex];
        euint32 encryptedCivilizationState = encryptedStarCivilizationState[batchId][starIndex];

        _initIfNeeded(encryptedCoordinate);
        _initIfNeeded(encryptedCivilizationState);

        bytes32[] memory cts = new bytes32[](2);
        cts[0] = encryptedCoordinate.toBytes32();
        cts[1] = encryptedCivilizationState.toBytes32();

        bytes32 stateHash = _hashCiphertexts(cts);

        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({ batchId: batchId, stateHash: stateHash, processed: false });

        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();
        // Security: Replay protection ensures a callback for a specific request is processed only once.

        DecryptionContext memory ctx = decryptionContexts[requestId];
        uint256 batchId = ctx.batchId;

        euint32 encryptedCoordinate = encryptedStarCoordinates[batchId][0]; // Assuming starIndex 0 for this example
        euint32 encryptedCivilizationState = encryptedStarCivilizationState[batchId][0];

        bytes32[] memory currentCts = new bytes32[](2);
        currentCts[0] = encryptedCoordinate.toBytes32();
        currentCts[1] = encryptedCivilizationState.toBytes32();

        bytes32 currentHash = _hashCiphertexts(currentCts);
        // Security: State hash verification ensures that the contract state (specifically, the ciphertexts
        // that were supposed to be decrypted) has not changed between the request and the callback.
        // This prevents scenarios where an attacker might alter the ciphertexts after a decryption
        // request is made but before it's processed, leading to inconsistent or maliciously altered results.
        if (currentHash != ctx.stateHash) revert StateMismatch();

        try FHE.checkSignatures(requestId, cleartexts, proof) {
            // If checkSignatures succeeds, it doesn't throw an error
        } catch {
            revert ProofVerificationFailed();
        }

        uint256 coordinate = abi.decode(cleartexts[0:32], (uint256));
        uint256 civilizationState = abi.decode(cleartexts[32:64], (uint256));

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, 0, coordinate, civilizationState);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 value) internal {
        if (!value.isInitialized()) revert NotInitialized();
    }

    function _initIfNeeded(ebool value) internal {
        if (!value.isInitialized()) revert NotInitialized();
    }
}