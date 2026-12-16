package com.nalandaps.qa.host;

import com.android.apksig.ApkVerifier;
import com.android.apksig.SigningCertificateLineage;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Host-only: never included in the helper DEX/APK. No certificate or issue is logged.
 * Public API source: AOSP apksig 184702d9d18877edf9e5296c4e191cf0aa2b5fbb.
 * Exact installed-jar compatibility is required at compile/runtime, with no fallback.
 * Fresh one-alias nonrotation helper only; not arbitrary APK/history authority.
 */
public final class OwnedHelperApkVerifier {
    private static final int DER_LIMIT = 16384;
    private static final int CERT_LIMIT = 8;
    private static final int APK_LIMIT = 5000000;
    private enum Reason {
        INPUT, EXPECTED_DER, VERIFY, ERRORS, WARNINGS, SIGNER_SET, IDENTITY,
        LINEAGE, IGNORED_V1, STAMP, API_UNAVAILABLE, API_EXCEPTION
    }
    private static final class Refused extends Exception {
        final Reason reason;
        Refused(Reason reason) { super(null, null, false, false); this.reason = reason; }
    }
    private final byte[] expected;
    private int certificates;
    private OwnedHelperApkVerifier(byte[] expected) { this.expected = expected; }
    private static void need(boolean value, Reason reason) throws Refused {
        if (!value) throw new Refused(reason);
    }
    private static void empty(List<?> entries, Reason reason) throws Refused {
        need(entries != null && entries.isEmpty(), reason);
    }
    private static void signerList(List<?> entries, boolean verified, int max) throws Refused {
        need(entries != null && entries.size() <= max
                && verified == !entries.isEmpty(), Reason.SIGNER_SET);
    }
    private void certificates(List<X509Certificate> chain, Reason shape) throws Exception {
        need(chain != null && !chain.isEmpty() && chain.size() <= CERT_LIMIT, shape);
        for (X509Certificate certificate : chain) {
            need(certificate != null && ++certificates <= CERT_LIMIT, shape);
            byte[] encoded = certificate.getEncoded();
            need(encoded != null && encoded.length > 0 && encoded.length <= DER_LIMIT
                    && Arrays.equals(encoded, expected), Reason.IDENTITY);
        }
    }
    private void lineage(SigningCertificateLineage lineage) throws Exception {
        if (lineage != null) certificates(lineage.getCertificatesInLineage(), Reason.LINEAGE);
    }
    private static byte[] expected(Path file) throws Exception {
        need(Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                && !Files.isSymbolicLink(file) && Files.size(file) > 0
                && Files.size(file) <= DER_LIMIT, Reason.EXPECTED_DER);
        byte[] encoded;
        try (InputStream input = Files.newInputStream(file, StandardOpenOption.READ,
                LinkOption.NOFOLLOW_LINKS)) {
            encoded = input.readNBytes(DER_LIMIT + 1);
        }
        need(encoded.length > 0 && encoded.length <= DER_LIMIT, Reason.EXPECTED_DER);
        ByteArrayInputStream input = new ByteArrayInputStream(encoded);
        try {
            java.security.cert.Certificate parsed = CertificateFactory.getInstance("X.509")
                    .generateCertificate(input);
            need(parsed instanceof X509Certificate && input.available() == 0
                    && Arrays.equals(parsed.getEncoded(), encoded), Reason.EXPECTED_DER);
        } catch (java.security.cert.CertificateException invalid) {
            throw new Refused(Reason.EXPECTED_DER);
        }
        return encoded;
    }
    private void verify(Path apk) throws Exception {
        need(Files.isRegularFile(apk, LinkOption.NOFOLLOW_LINKS)
                && !Files.isSymbolicLink(apk) && Files.size(apk) > 0
                && Files.size(apk) <= APK_LIMIT, Reason.INPUT);
        // Default manifest-derived minimum and full default maximum are unchanged.
        ApkVerifier.Result result = new ApkVerifier.Builder(apk.toFile()).build().verify();
        need(result != null && result.isVerified(), Reason.VERIFY);
        empty(result.getErrors(), Reason.ERRORS);
        empty(result.getWarnings(), Reason.WARNINGS);
        need(!result.containsErrors(), Reason.ERRORS);
        need(result.getSourceStampInfo() == null && !result.isSourceStampVerified(), Reason.STAMP);
        empty(result.getV1SchemeIgnoredSigners(), Reason.IGNORED_V1);

        List<ApkVerifier.Result.V1SchemeSignerInfo> v1 = result.getV1SchemeSigners();
        List<ApkVerifier.Result.V2SchemeSignerInfo> v2 = result.getV2SchemeSigners();
        List<ApkVerifier.Result.V3SchemeSignerInfo> v3 = result.getV3SchemeSigners();
        List<ApkVerifier.Result.V3SchemeSignerInfo> v31 = result.getV31SchemeSigners();
        List<ApkVerifier.Result.V4SchemeSignerInfo> v4 = result.getV4SchemeSigners();
        // Extra ordinary identities refuse, even if their certificate bytes repeat.
        signerList(v1, result.isVerifiedUsingV1Scheme(), 1);
        signerList(v2, result.isVerifiedUsingV2Scheme(), 1);
        signerList(v3, result.isVerifiedUsingV3Scheme(), CERT_LIMIT);
        signerList(v31, result.isVerifiedUsingV31Scheme(), CERT_LIMIT);
        signerList(v4, result.isVerifiedUsingV4Scheme(), CERT_LIMIT);
        need(!v1.isEmpty() || !v2.isEmpty() || !v3.isEmpty() || !v31.isEmpty()
                || !v4.isEmpty(), Reason.SIGNER_SET);
        for (ApkVerifier.Result.V1SchemeSignerInfo signer : v1) {
            need(signer != null, Reason.SIGNER_SET);
            empty(signer.getErrors(), Reason.ERRORS); empty(signer.getWarnings(), Reason.WARNINGS);
            certificates(signer.getCertificateChain(), Reason.SIGNER_SET);
        }
        for (ApkVerifier.Result.V2SchemeSignerInfo signer : v2) {
            need(signer != null, Reason.SIGNER_SET);
            empty(signer.getErrors(), Reason.ERRORS); empty(signer.getWarnings(), Reason.WARNINGS);
            certificates(signer.getCertificates(), Reason.SIGNER_SET);
        }
        ranges(v3); ranges(v31);
        for (ApkVerifier.Result.V4SchemeSignerInfo signer : v4) {
            need(signer != null, Reason.SIGNER_SET);
            // Aggregate containsErrors does not cover V4 in the pinned public source.
            empty(signer.getErrors(), Reason.ERRORS); empty(signer.getWarnings(), Reason.WARNINGS);
            certificates(signer.getCertificates(), Reason.SIGNER_SET);
        }
        // This list is latest-only for some schemes: additional evidence, not sole authority.
        certificates(result.getSignerCertificates(), Reason.SIGNER_SET);
        lineage(result.getSigningCertificateLineage());
        need(certificates > 0, Reason.SIGNER_SET);
    }
    private void ranges(List<ApkVerifier.Result.V3SchemeSignerInfo> signers) throws Exception {
        Set<String> ranges = new HashSet<>();
        for (ApkVerifier.Result.V3SchemeSignerInfo signer : signers) {
            need(signer != null, Reason.SIGNER_SET);
            empty(signer.getErrors(), Reason.ERRORS); empty(signer.getWarnings(), Reason.WARNINGS);
            int min = signer.getMinSdkVersion(), max = signer.getMaxSdkVersion();
            need(min >= 0 && min <= max && ranges.add(min + ":" + max + ":"
                    + signer.getRotationTargetsDevRelease()), Reason.SIGNER_SET);
            certificates(signer.getCertificates(), Reason.SIGNER_SET);
            lineage(signer.getSigningCertificateLineage());
        }
    }
    public static void main(String[] args) {
        Reason failure = null;
        try {
            need(args != null && args.length == 2, Reason.INPUT);
            new OwnedHelperApkVerifier(expected(Path.of(args[1]))).verify(Path.of(args[0]));
        } catch (Refused refused) {
            failure = refused.reason;
        } catch (LinkageError unavailable) {
            failure = Reason.API_UNAVAILABLE;
        } catch (Throwable unavailable) {
            // Never stringify exceptions, issue parameters, certificates or input paths.
            failure = Reason.API_EXCEPTION;
        }
        if (failure == null) {
            System.out.print("NPS_HELPER_APK_VERIFY_V1 PASS\n");
        } else {
            System.out.print("NPS_HELPER_APK_VERIFY_V1 FAIL " + failure.name() + "\n");
        }
        System.out.flush();
        System.exit(failure == null ? 0 : 1);
    }
}
