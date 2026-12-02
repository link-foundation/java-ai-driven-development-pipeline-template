import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

import com.openhtmltopdf.outputdevice.helper.BaseRendererBuilder.TextDirection;
import com.vladsch.flexmark.html2md.converter.FlexmarkHtmlConverter;
import com.vladsch.flexmark.pdf.converter.PdfConverterExtension;

class SpotlessConverterSmoke {
  public static void main(String[] args) {
    String html = "<html><body><h1>Formatter dependency smoke test</h1></body></html>";
    String markdown = FlexmarkHtmlConverter.builder().build().convert(html);
    if (!markdown.startsWith("Formatter dependency smoke test\n=")) {
      throw new AssertionError(markdown);
    }

    ByteArrayOutputStream pdf = new ByteArrayOutputStream();
    PdfConverterExtension.exportToPdf(pdf, html, "", TextDirection.RTL);
    if (!pdf.toString(StandardCharsets.ISO_8859_1).startsWith("%PDF-")) {
      throw new AssertionError("Flexmark did not produce a PDF");
    }
  }
}
