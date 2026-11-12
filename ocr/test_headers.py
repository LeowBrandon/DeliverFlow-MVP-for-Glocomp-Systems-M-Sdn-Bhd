import unittest,tempfile
from pathlib import Path
from worker import extract_header,pages

def box(text,x,y,width=200):return {'text':text,'recognizer_score':.95,'box':[[x,y],[x+width,y],[x+width,y+22],[x,y+22]]}
class HeaderTests(unittest.TestCase):
 def test_separate_label_boxes_dates_and_delivery_column(self):
  e=[box('DELIVERY ORDER',600,20),box('DO No.',600,70,170),box(': DO 1234567',745,70),box('DO Date',600,110,130),box(': 06.11.2026',745,110),box('Sales Order No.:1',600,150,180),box('1234999',770,150),box('SOLD TO: BILLING CO',50,300),box('DELIVER TO: RECEIVER CO',600,300),box('Wrong billing address',50,340),box('10 Test Road',620,340),box('Malaysia',620,380),box('Tel: 123',620,420),box('Description',400,500)]
  f,_,kind=extract_header(e);self.assertEqual(kind,'DO');self.assertEqual(f['reference_number'],'DO 1234567');self.assertEqual(f['so_number'],'1234999');self.assertEqual(f['document_date'],'2026-11-06');self.assertEqual(f['customer_name'],'RECEIVER CO');self.assertEqual(f['delivery_address'],'10 Test Road Malaysia')
 def test_purchase_order_counterparty_and_masked_amount_are_not_invented(self):
  e=[box('PURCHASE ORDER',600,20),box('Document No.',600,70,160),box('::PO7654321',745,70),box('Document Date: 23.10.2026',600,110),box('To:',30,300,50),box('VT-TEST-01',100,300),box('Example Supplier Sdn Bhd',100,340),box('Supplier road',100,380),box('Deliver To: Own Company Road',600,300),box('Malaysia',620,340),box('Qty',700,500),box('Tax Amount 0.00',800,530),box('GROSS',850,650),box('RM',1050,650)]
  f,_,kind=extract_header(e);self.assertEqual(kind,'PO');self.assertEqual(f['reference_number'],'PO 7654321');self.assertEqual(f['po_number'],'PO 7654321');self.assertEqual(f['customer_name'],'Example Supplier Sdn Bhd');self.assertEqual(f['delivery_address'],'Own Company Road Malaysia');self.assertEqual(f['amount_rm'],'')
 def test_pdf_uses_page_one_by_default_and_keeps_full_scan_opt_in(self):
  import fitz
  with tempfile.TemporaryDirectory() as folder:
   path=Path(folder)/'packet.pdf';doc=fitz.open();doc.new_page();doc.new_page();doc.save(path);doc.close()
   self.assertEqual(len(list(pages(path))),1);self.assertEqual(len(list(pages(path,True))),2)
if __name__=='__main__':unittest.main()
